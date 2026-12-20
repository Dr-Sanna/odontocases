// src/pages/CaseDetail.jsx
import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, Link, NavLink, useLocation } from 'react-router-dom';

import PageTitle from '../components/PageTitle';
import Breadcrumbs from '../components/Breadcrumbs';
import QuizBlock from '../components/QuizBlock';
import CaseMarkdown from '../components/CaseMarkdown';
import CaseDetailOutline, { useCaseDetailOutline } from '../components/CaseDetailOutline';

import { strapiFetch, imgUrl, isAbortError } from '../lib/strapi';
import { getCaseFromCache, setCaseToCache, deleteCaseFromCache, prefetchCase } from '../lib/caseCache';
import {
  getPathologyFromCache,
  setPathologyToCache,
  deletePathologyFromCache,
  prefetchPathology,
} from '../lib/pathologyCache';

import { BottomExpandIcon, BottomCollapseIcon } from '../components/Icons';
import { useCaseDetailSidebar } from '../ui/CaseDetailSidebarContext';

import './CaseDetail.css';
import '../styles/AssociatedCasesList.css';

const CASES_ENDPOINT = import.meta.env.VITE_CASES_ENDPOINT || '/cases';
const PATHO_ENDPOINT = import.meta.env.VITE_PATHO_ENDPOINT || '/pathologies';
const ATLAS_TAXONOMY_ENDPOINT = import.meta.env.VITE_ATLAS_TAXONOMY_ENDPOINT || '/atlas-taxonomy';
const DOCS_ENDPOINT = import.meta.env.VITE_DOCS_ENDPOINT || '/doc-nodes';
const PUB_STATE = import.meta.env.DEV ? 'preview' : 'live';

// La taxonomie est un Single Type léger et commun à toutes les fiches Atlas.
// On la garde en mémoire pour éviter une requête à chaque navigation CaseDetail.
let atlasTaxonomyCache = null;
let atlasTaxonomyPromise = null;
const DOCS_DEFAULT_SUBJECT_SLUG = import.meta.env.VITE_DOCS_DEFAULT_SUBJECT_SLUG || 'moco';
const DOCS_DEFAULT_CHAPTER_SLUG = import.meta.env.VITE_DOCS_DEFAULT_CHAPTER_SLUG || 'medecine-orale';

const LS_KEY_COLLAPSE = 'cd-sidebar-collapsed';
const LS_KEY_SIDEBAR_VIEW = 'cd-sidebar-view';
const LS_KEY_EXPANDED_PATHOLOGY = 'cd-expanded-pathology';
const LS_KEY_EXPANDED_DOC_ITEM = 'cd-expanded-doc-item';

/** Breakpoint helper */
function useIsNarrow(maxWidthPx = 980) {
  const get = () => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia(`(max-width: ${maxWidthPx}px)`).matches;
  };
  const [isNarrow, setIsNarrow] = useState(get);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;

    const mq = window.matchMedia(`(max-width: ${maxWidthPx}px)`);
    const onChange = () => setIsNarrow(mq.matches);

    onChange();
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else mq.addListener(onChange);

    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', onChange);
      else mq.removeListener(onChange);
    };
  }, [maxWidthPx]);

  return isNarrow;
}

/** Tri numérique par slug (extrait le premier groupe de chiffres). */
function compareBySlugNumberAsc(a, b) {
  const sa = String(a?.slug ?? '');
  const sb = String(b?.slug ?? '');
  const na = sa.match(/\d+/);
  const nb = sb.match(/\d+/);
  const ai = na ? parseInt(na[0], 10) : Number.POSITIVE_INFINITY;
  const bi = nb ? parseInt(nb[0], 10) : Number.POSITIVE_INFINITY;

  if (Number.isFinite(ai) && Number.isFinite(bi)) {
    if (ai !== bi) return ai - bi;
    return sa.localeCompare(sb, 'fr', { numeric: true, sensitivity: 'base' });
  }
  if (Number.isFinite(ai)) return -1;
  if (Number.isFinite(bi)) return 1;
  return sa.localeCompare(sb, 'fr', { numeric: true, sensitivity: 'base' });
}

function typeLabelFromKey(typeKey) {
  if (typeKey === 'qa') return 'Q/R';
  if (typeKey === 'quiz') return 'Quiz';
  if (typeKey === 'presentation') return 'Présentation';
  if (typeKey === 'doc') return 'Documentation';
  return null;
}

function badgeVariantFromKey(typeKey) {
  if (typeKey === 'qa') return 'success';
  if (typeKey === 'quiz') return 'info';
  if (typeKey === 'doc') return 'secondary';
  return 'danger';
}

/** Normalise Strapi v4/v5: data/attributes ou objet direct */
function normalizeEntity(node) {
  if (!node) return null;
  if (node.attributes) return { id: node.id, ...node.attributes };
  return node;
}
function normalizeRelationArray(rel) {
  if (!rel) return [];
  if (Array.isArray(rel)) return rel.map(normalizeEntity).filter(Boolean);
  if (Array.isArray(rel.data)) return rel.data.map(normalizeEntity).filter(Boolean);
  if (Array.isArray(rel?.results)) return rel.results.map(normalizeEntity).filter(Boolean);
  return [];
}
function normalizeRelationEntity(rel) {
  if (!rel) return null;
  if (rel?.data) return normalizeEntity(rel.data);
  return normalizeEntity(rel);
}

/** Badge helpers (pathologies.badges) */
function pickPrimaryBadge(badgesRel) {
  const list = normalizeRelationArray(badgesRel);
  const first = list.find((b) => b && (b.label || b.variant));
  if (!first?.label) return null;
  return { text: first.label, variant: first.variant || 'info' };
}
function ensureBadge(b) {
  if (!b || typeof b !== 'object') return null;
  const text = typeof b.text === 'string' ? b.text : typeof b.label === 'string' ? b.label : '';
  if (!text) return null;
  const variant = typeof b.variant === 'string' ? b.variant : 'info';
  return { text, variant };
}
function normalizeBadgesList(badgesRel) {
  const list = normalizeRelationArray(badgesRel)
    .map(ensureBadge)
    .filter(Boolean);

  return list.length ? list : [];
}
function firstBadgeFromList(list) {
  return Array.isArray(list) && list.length ? list[0] : null;
}

function badgeIdentity(badge) {
  const normalized = ensureBadge(badge);
  return normalized?.text ? normalized.text.trim().toLocaleLowerCase('fr') : '';
}

/**
 * Fusionne plusieurs listes en conservant leur ordre.
 * Un même libellé n'est affiché qu'une fois : le premier rencontré gagne.
 * Cela garantit l'ordre : badges taxonomiques → badges custom de la fiche.
 */
function mergeBadgeLists(...sources) {
  const merged = [];
  const seen = new Set();

  for (const source of sources) {
    const list = Array.isArray(source) ? source.map(ensureBadge).filter(Boolean) : [];
    for (const badge of list) {
      const key = badgeIdentity(badge);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(badge);
    }
  }

  return merged;
}

function normalizeClassifications(value) {
  const list = Array.isArray(value)
    ? value
    : Array.isArray(value?.data)
      ? value.data
      : value
        ? [value]
        : [];

  return list
    .map((entry) => normalizeEntity(entry))
    .filter(Boolean)
    .map((entry) => ({
      categoryId: String(entry?.categoryId || '').trim(),
      subcategoryId: String(entry?.subcategoryId || '').trim(),
      subdivisionId: String(entry?.subdivisionId || '').trim(),
    }))
    .filter((entry) => entry.categoryId || entry.subcategoryId || entry.subdivisionId);
}

function taxonomyPayloadFromResponse(response) {
  const entity = normalizeEntity(response?.data) || normalizeEntity(response);
  const taxonomy = entity?.taxonomy;
  return taxonomy && typeof taxonomy === 'object' && !Array.isArray(taxonomy) ? taxonomy : null;
}

async function loadAtlasTaxonomy({ force = false } = {}) {
  if (!force && atlasTaxonomyCache) return atlasTaxonomyCache;
  if (!force && atlasTaxonomyPromise) return atlasTaxonomyPromise;

  const request = strapiFetch(ATLAS_TAXONOMY_ENDPOINT, {
    params: { fields: ['taxonomy'] },
  }).then((response) => {
    const taxonomy = taxonomyPayloadFromResponse(response);
    if (taxonomy) atlasTaxonomyCache = taxonomy;
    return taxonomy;
  });

  if (force) return request;

  atlasTaxonomyPromise = request;
  try {
    return await request;
  } finally {
    atlasTaxonomyPromise = null;
  }
}

/**
 * Résout les badges généraux pour chaque classification dans l'ordre :
 * catégorie → sous-catégorie → subdivision.
 * Si une fiche possède plusieurs classifications, leurs branches sont parcourues
 * dans l'ordre enregistré dans Strapi. Les doublons de libellé sont supprimés.
 */
function resolveTaxonomyBadges(taxonomy, classificationsValue) {
  if (!taxonomy || !Array.isArray(taxonomy.categories)) return [];

  const classifications = normalizeClassifications(classificationsValue);
  if (!classifications.length) return [];

  const resolved = [];

  for (const classification of classifications) {
    const category = taxonomy.categories.find((node) => node?.id === classification.categoryId) || null;
    if (!category) continue;

    resolved.push(...normalizeBadgesList(category?.badges));

    const subcategories = Array.isArray(category?.subcategories) ? category.subcategories : [];
    const subcategory = classification.subcategoryId
      ? subcategories.find((node) => node?.id === classification.subcategoryId) || null
      : null;

    if (!subcategory) continue;
    resolved.push(...normalizeBadgesList(subcategory?.badges));

    const subdivisions = Array.isArray(subcategory?.subdivisions) ? subcategory.subdivisions : [];
    const subdivision = classification.subdivisionId
      ? subdivisions.find((node) => node?.id === classification.subdivisionId) || null
      : null;

    if (subdivision) resolved.push(...normalizeBadgesList(subdivision?.badges));
  }

  return mergeBadgeLists(resolved);
}

/** Autres appellations des pathologies Atlas */
function normalizeAliasesList(aliasesRel, pathologyTitle = '') {
  const titleKey = String(pathologyTitle || '').trim().toLocaleLowerCase('fr');
  const seen = new Set();

  return normalizeRelationArray(aliasesRel)
    .map((entry) => {
      if (typeof entry === 'string') return entry.trim();
      if (!entry || typeof entry !== 'object') return '';

      const value = entry.name ?? entry.alias ?? entry.title ?? entry.label ?? entry.value ?? entry.text;
      return typeof value === 'string' ? value.trim() : '';
    })
    .filter((name) => {
      if (!name) return false;
      const key = name.toLocaleLowerCase('fr');
      if (key === titleKey || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** Liens complémentaires affichés en fin de fiche Atlas */
function normalizeFurtherLinksList(value) {
  if (!Array.isArray(value)) return [];

  const seen = new Set();

  return value
    .map((entry) => {
      let label = '';
      let url = '';

      // Format actuellement envoyé par l'importeur vers Strapi :
      // { label: "...", url: "..." }
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        label = String(entry.label ?? entry.title ?? entry.text ?? '').trim();
        url = String(entry.url ?? entry.href ?? entry.link ?? '').trim();
      }
      // Compatibilité avec une éventuelle saisie JSON compacte directement dans Strapi.
      else if (Array.isArray(entry)) {
        label = String(entry[0] ?? '').trim();
        url = String(entry[1] ?? '').trim();
      }

      if (!label || !url) return null;

      // Le même contrat que l'importeur : URL web absolue ou chemin interne du site.
      const isSafeUrl = /^https?:\/\/\S+$/i.test(url) || /^\/(?!\/)\S*$/.test(url);
      if (!isSafeUrl) return null;

      const key = `${label}\u0000${url}`;
      if (seen.has(key)) return null;
      seen.add(key);

      return { label, url };
    })
    .filter(Boolean);
}

function escapeMarkdownLinkLabel(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

function buildFurtherLinksMarkdown(links = []) {
  const list = Array.isArray(links) ? links : [];
  if (!list.length) return '';

  const callouts = list.map(({ label, url }) => {
    const safeLabel = escapeMarkdownLinkLabel(label);
    // Les chevrons rendent la destination Markdown robuste, notamment si l'URL
    // contient des parenthèses. Les URL sont déjà filtrées ci-dessus.
    return `> [!info] [${safeLabel}](<${url}>)`;
  });

  return `## Pour aller plus loin\n\n${callouts.join('\n\n')}`;
}

/** Galerie structurée des pathologies Atlas */
function normalizeGalleryList(galleryRel, pathologyTitle = '') {
  return normalizeRelationArray(galleryRel)
    .map((entry, index) => {
      const image = normalizeRelationEntity(entry?.image);
      if (!image) return null;

      // imgUrl() utilise "thumbnail" par défaut : demander explicitement
      // un format inexistant permet de retomber sur media.url, donc l’original.
      const fullImageUrl = imgUrl(image, 'original') || null;
      const imageUrl = imgUrl(image, 'large') || imgUrl(image, 'medium') || fullImageUrl;
      if (!imageUrl) return null;

      const fallbackAlt = pathologyTitle
        ? `${pathologyTitle} — image ${index + 1}`
        : `Image ${index + 1}`;

      return {
        ...entry,
        image,
        imageUrl,
        fullImageUrl,
        alt: entry?.alt || image?.alternativeText || entry?.title || fallbackAlt,
        title: typeof entry?.title === 'string' ? entry.title.trim() : '',
        caption: typeof entry?.caption === 'string' ? entry.caption.trim() : '',
        credit: typeof entry?.credit === 'string' ? entry.credit.trim() : '',
        sourceUrl: typeof entry?.sourceUrl === 'string' ? entry.sourceUrl.trim() : '',
      };
    })
    .filter(Boolean);
}

function decodeGalleryMetadataValue(value) {
  try {
    return decodeURIComponent(String(value || ''));
  } catch {
    return String(value || '');
  }
}

function galleryGroupKeyFromSourceUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';

  const hashIndex = raw.indexOf('#');
  if (hashIndex === -1) return '';

  const fragment = raw.slice(hashIndex + 1);
  const groupPart = fragment
    .split('&')
    .find((part) => /^odonto-group=/i.test(part));

  if (!groupPart) return '';
  const encoded = groupPart.slice(groupPart.indexOf('=') + 1);
  return decodeGalleryMetadataValue(encoded).trim();
}

function normalizeGalleryGroupIdentity(value) {
  return String(value || '').trim().toLocaleLowerCase('fr');
}

function gallerySourceUrlWithoutGroupMetadata(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';

  const hashIndex = raw.indexOf('#');
  if (hashIndex === -1) return raw;

  const base = raw.slice(0, hashIndex);
  const fragmentParts = raw
    .slice(hashIndex + 1)
    .split('&')
    .filter(Boolean)
    .filter((part) => !/^odonto-group=/i.test(part));

  return fragmentParts.length ? `${base}#${fragmentParts.join('&')}` : base;
}

function isBibliographicGalleryMarker(marker) {
  return marker?.kind === 'citation' || marker?.kind === 'case';
}

function gallerySingleItemLogicalSpan(item) {
  const width = Number(item?.image?.width) || 0;
  const height = Number(item?.image?.height) || 0;
  
  if (width > 0 && height > 0) {
    const ratio = width / height;
    /*
     * Les images franchement panoramiques peuvent compter pour 2 images
     * logiques dans l'algorithme de composition. Cela permet par exemple à
     * une ligne « image normale + image très large » d'occuper toute la
     * largeur comme un ensemble 1 + 2 = 3.
     */
    if (ratio >= 1.55) return 2;
  }

  return 1;
}

function buildGalleryLayoutUnits(galleryItems = []) {
  const items = Array.isArray(galleryItems) ? galleryItems : [];
  const units = [];
  let index = 0;

  while (index < items.length) {
    const identity = normalizeGalleryGroupIdentity(
      galleryGroupKeyFromSourceUrl(items[index]?.sourceUrl)
    );

    if (identity) {
      let endIndex = index + 1;
      while (endIndex < items.length) {
        const nextIdentity = normalizeGalleryGroupIdentity(
          galleryGroupKeyFromSourceUrl(items[endIndex]?.sourceUrl)
        );
        if (nextIdentity !== identity) break;
        endIndex += 1;
      }

      const count = endIndex - index;
      if (count >= 2) {
        units.push({
          kind: 'group',
          identity,
          startIndex: index,
          endIndex: endIndex - 1,
          count,
        });
        index = endIndex;
        continue;
      }
    }

    units.push({
      kind: 'single',
      identity: '',
      startIndex: index,
      endIndex: index,
      count: 1,
      logicalSpan: gallerySingleItemLogicalSpan(items[index]),
    });
    index += 1;
  }

  return units;
}


function galleryLayoutUnitSpan(unit) {
  const logicalSpan = Number(unit?.logicalSpan) || 0;
  if (logicalSpan > 0) return Math.min(logicalSpan, 4);

  const count = Math.max(1, Number(unit?.count) || 1);
  return Math.min(count, 4);
}

/*
 * Répartit les unités atomiques de la galerie dans des lignes de 4 images.
 *
 * Priorités visuelles :
 * - groupe de 4 seul ;
 * - groupe de 3 + image seule ;
 * - groupe de 2 + groupe de 2 ;
 * - groupe de 2 + 2 images seules ;
 * - 4 images seules.
 *
 * On conserve l'ordre d'origine dès que la première unité peut participer à
 * une ligne complète. Si elle ne le peut pas mais qu'une combinaison complète
 * existe juste après, elle est différée : cela évite de créer un trou de 1 ou
 * 2 colonnes alors qu'une ligne harmonieuse est possible.
 */
function buildGalleryLayoutRows(layoutUnits = []) {
  const remaining = (Array.isArray(layoutUnits) ? layoutUnits : []).map((unit, order) => ({
    ...unit,
    layoutOrder: order,
    span: galleryLayoutUnitSpan(unit),
  }));
  const rows = [];

  /*
   * Composition de la galerie :
   * - règle générale : remplir autant que possible des lignes de 3 images
   *   logiques avant de créer la ligne suivante ;
   * - exception : un groupe atomique de 4 occupe seul toute la ligne ;
   * - exception : deux groupes atomiques de 2 peuvent partager une ligne 2+2 ;
   * - une image panoramique peut compter pour 2 via galleryLayoutUnitSpan().
   *
   * Cette stratégie évite le découpage « équilibré » 3 + 2 + 2 pour 7 images.
   * On obtient désormais 3 + 3 + 1, ce qui garde les deux premières lignes
   * denses et laisse la dernière image à sa largeur plafonnée naturelle.
   */
  const takeSelection = (selection) => {
    const unique = [...new Set(selection)].sort((a, b) => a - b);
    const rowUnits = unique.map((index) => remaining[index]);

    [...unique].sort((a, b) => b - a).forEach((index) => {
      remaining.splice(index, 1);
    });

    return rowUnits;
  };

  const findExactSelection = (target, { requireFirst = false } = {}) => {
    let found = null;

    const visit = (startIndex, sum, selection) => {
      if (found) return;
      if (sum === target) {
        if (!requireFirst || selection.includes(0)) found = [...selection];
        return;
      }
      if (sum >= target) return;

      for (let index = startIndex; index < remaining.length; index += 1) {
        const span = remaining[index]?.span || 0;

        // Les groupes de 4 sont réservés à leur propre ligne.
        if (span >= 4) continue;

        const nextSum = sum + span;
        if (nextSum > target) continue;

        selection.push(index);
        visit(index + 1, nextSum, selection);
        selection.pop();
        if (found) return;
      }
    };

    visit(0, 0, []);
    return found;
  };

  while (remaining.length) {
    const first = remaining[0];

    // Groupe atomique de 4 : toujours une ligne complète autonome.
    if ((first?.span || 0) >= 4) {
      const units = takeSelection([0]);
      rows.push({ units, usedColumns: 4 });
      continue;
    }

    // Deux groupes réels de 2 : exception volontaire 2 + 2.
    if (first?.span === 2 && first?.kind === 'group') {
      const secondGroupOfTwo = remaining.findIndex(
        (unit, index) => index > 0 && unit?.span === 2 && unit?.kind === 'group'
      );

      if (secondGroupOfTwo !== -1) {
        const units = takeSelection([0, secondGroupOfTwo]);
        rows.push({ units, usedColumns: 4 });
        continue;
      }
    }

    // Priorité absolue à une ligne normale complète de 3.
    const fullRowSelection =
      findExactSelection(3, { requireFirst: true }) ||
      findExactSelection(3, { requireFirst: false });

    if (fullRowSelection) {
      const units = takeSelection(fullRowSelection);
      rows.push({
        units,
        usedColumns: units.reduce((sum, unit) => sum + unit.span, 0),
      });
      continue;
    }

    // Plus aucune combinaison de 3 n'est possible : on termine avec 2 puis 1.
    const twoSelection =
      findExactSelection(2, { requireFirst: true }) ||
      findExactSelection(2, { requireFirst: false });

    if (twoSelection) {
      const units = takeSelection(twoSelection);
      rows.push({
        units,
        usedColumns: units.reduce((sum, unit) => sum + unit.span, 0),
      });
      continue;
    }

    const units = takeSelection([0]);
    rows.push({
      units,
      usedColumns: units.reduce((sum, unit) => sum + unit.span, 0),
    });
  }

  return rows;
}

/*
 * Égalise la hauteur de la partie "légende" uniquement entre les blocs qui
 * sont réellement sur la même ligne visuelle. On mesure les hauteurs naturelles
 * puis on applique la plus grande comme min-height via une variable CSS locale.
 *
 * Le calcul se base sur la position réelle des unités, donc il reste correct si
 * le responsive fait passer certains blocs à la ligne sur petit écran.
 */
function useGalleryRowCaptionEqualizer(layoutRows = []) {
  const rootRef = useRef(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;

    let raf = 0;
    let lastObservedWidth = -1;

    const imageRatio = (image) => {
      const naturalWidth = Number(image?.naturalWidth) || 0;
      const naturalHeight = Number(image?.naturalHeight) || 0;
      if (naturalWidth > 0 && naturalHeight > 0) return naturalWidth / naturalHeight;

      const fallbackWidth = Number(image?.dataset?.galleryWidth) || 0;
      const fallbackHeight = Number(image?.dataset?.galleryHeight) || 0;
      if (fallbackWidth > 0 && fallbackHeight > 0) return fallbackWidth / fallbackHeight;

      return 4 / 3;
    };

    const px = (value) => {
      const parsed = Number.parseFloat(value);
      return Number.isFinite(parsed) ? parsed : 0;
    };

    const measure = () => {
      raf = 0;
      const rows = Array.from(root.querySelectorAll('.cd-pathology-gallery-row'));
      if (!rows.length) return;

      /*
       * Justification des images ligne par ligne.
       * Chaque ligne contient toujours les mêmes 4 images logiques, mais sa
       * hauteur est calculée à partir des ratios réels des fichiers chargés.
       * Les cartes peuvent donc avoir des largeurs différentes, tandis que
       * toutes les images d'une même ligne ont exactement la même hauteur.
       */
      rows.forEach((row) => {
        const units = Array.from(row.children).filter((element) =>
          element.classList?.contains('cd-gallery-unit')
        );
        if (!units.length) return;

        const rowStyle = window.getComputedStyle(row);
        const rowGap = px(rowStyle.columnGap || rowStyle.gap);
        const rowWidth = row.getBoundingClientRect().width;

        let ratioSum = 0;
        let internalGaps = 0;
        const unitModels = [];

        units.forEach((unit) => {
          const images = Array.from(unit.querySelectorAll('.cd-gallery-image'));
          const ratios = images.map(imageRatio);
          const unitRatio = ratios.reduce((sum, ratio) => sum + ratio, 0) || 4 / 3;

          const groupGrid = unit.querySelector('.cd-gallery-group-grid');
          let groupGap = 0;
          if (groupGrid && ratios.length > 1) {
            const groupStyle = window.getComputedStyle(groupGrid);
            groupGap = px(groupStyle.columnGap || groupStyle.gap);
            internalGaps += groupGap * (ratios.length - 1);
          }

          ratioSum += unitRatio;
          unitModels.push({ unit, ratios, unitRatio, groupGrid, groupGap });
        });

        const externalGaps = rowGap * Math.max(0, units.length - 1);

        /*
         * Une ligne de 3 ou 4 images peut utiliser toute la largeur.
         * Une ligne incomplète de 1 ou 2 images est plafonnée à la largeur
         * qu'occuperaient respectivement 1/3 ou 2/3 d'une ligne de 3 images.
         *
         * On évite ainsi qu'une ou deux images isolées deviennent
         * disproportionnellement grandes, tout en conservant la justification
         * complète des lignes de 3 images.
         */
        const logicalImageCount = Math.max(
          1,
          Number.parseInt(row.dataset.galleryRowColumns || '', 10) || 1
        );

        /*
         * Base : 1 image = max 1/3, 2 images = max 2/3, 3+ = pleine largeur.
         *
         * Exception responsive aux ratios réels : si une ligne ne contient
         * physiquement que 2 images et qu'elles sont toutes deux nettement
         * paysagères en moyenne, on autorise la ligne à occuper 100 %.
         *
         * On se base ici sur naturalWidth / naturalHeight, donc la décision
         * reste correcte même si Strapi ne fournit pas les dimensions du média.
         */
        const physicalImageCount = unitModels.reduce(
          (sum, model) => sum + model.ratios.length,
          0
        );
        const averageImageRatio =
          physicalImageCount > 0 ? ratioSum / physicalImageCount : 0;

        let rowFillRatio = Math.min(1, logicalImageCount / 3);

        if (physicalImageCount === 2 && averageImageRatio >= 1.55) {
          rowFillRatio = 1;
        }

        const targetRowWidth = rowWidth * rowFillRatio;

        const availableImageWidth = Math.max(
          1,
          targetRowWidth - externalGaps - internalGaps
        );
        const rowImageHeight = Math.max(
          1,
          availableImageWidth / Math.max(ratioSum, 0.0001)
        );

        row.style.setProperty('--cd-gallery-row-image-h', `${rowImageHeight}px`);

        unitModels.forEach(({ unit, ratios, unitRatio, groupGrid, groupGap }) => {
          const unitWidth = unitRatio * rowImageHeight + groupGap * Math.max(0, ratios.length - 1);
          unit.style.setProperty('--cd-gallery-unit-w', `${unitWidth}px`);

          if (groupGrid && ratios.length) {
            const groupColumns = ratios.map((ratio) => `${ratio}fr`).join(' ');

            /*
             * La même géométrie de colonnes doit piloter les images ET les
             * légendes individuelles du groupe. La variable est donc portée
             * par l'unité parente, puis héritée par la grille d'images et la
             * bande de captions qui sont deux éléments frères.
             */
            unit.style.setProperty('--cd-gallery-group-columns', groupColumns);
            groupGrid.style.setProperty('--cd-gallery-group-columns', groupColumns);
          }
        });
      });

      const units = Array.from(root.querySelectorAll('.cd-gallery-unit'));
      units.forEach((unit) => unit.style.removeProperty('--cd-gallery-row-caption-h'));

      const measured = units.map((unit) => {
        const unitRect = unit.getBoundingClientRect();
        const captions = Array.from(
          unit.querySelectorAll(
            '.cd-gallery-caption-copy, .cd-gallery-shared-caption-copy, .cd-gallery-shared-caption-column'
          )
        ).filter((element) => {
          const style = window.getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
        });

        const naturalCaptionHeight = captions.reduce(
          (max, element) => Math.max(max, element.getBoundingClientRect().height),
          0
        );

        return {
          unit,
          top: unitRect.top,
          naturalCaptionHeight,
        };
      });

      const visualRows = [];
      measured.forEach((entry) => {
        let visualRow = visualRows.find((candidate) => Math.abs(candidate.top - entry.top) <= 2);
        if (!visualRow) {
          visualRow = { top: entry.top, entries: [], maxCaptionHeight: 0 };
          visualRows.push(visualRow);
        }
        visualRow.entries.push(entry);
        visualRow.maxCaptionHeight = Math.max(visualRow.maxCaptionHeight, entry.naturalCaptionHeight);
      });

      visualRows.forEach((visualRow) => {
        if (visualRow.maxCaptionHeight <= 0) return;
        const height = `${Math.ceil(visualRow.maxCaptionHeight)}px`;
        visualRow.entries.forEach(({ unit }) => {
          unit.style.setProperty('--cd-gallery-row-caption-h', height);
        });
      });
    };

    const schedule = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };

    schedule();

    const images = Array.from(root.querySelectorAll('.cd-gallery-image'));
    images.forEach((image) => image.addEventListener('load', schedule));

    let observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect?.width ?? root.getBoundingClientRect().width;
        if (Math.abs(width - lastObservedWidth) <= 0.5) return;
        lastObservedWidth = width;
        schedule();
      });
      observer.observe(root);
    }

    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(schedule).catch(() => {});
    }

    window.addEventListener('resize', schedule);

    return () => {
      if (raf) cancelAnimationFrame(raf);
      images.forEach((image) => image.removeEventListener('load', schedule));
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [layoutRows]);

  return rootRef;
}

function galleryInternalSourcePath(value) {
  const raw = gallerySourceUrlWithoutGroupMetadata(value);
  if (!raw || !raw.startsWith('/')) return '';
  return raw;
}

function galleryCaseSlugFromSourceUrl(value) {
  const internalPath = galleryInternalSourcePath(value);
  if (!internalPath) return '';

  try {
    const parsed = new URL(internalPath, 'https://odontocases.local');
    const parts = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] !== 'atlas' || parts.length < 3) return '';
    return parts[2] || '';
  } catch {
    return '';
  }
}

function gallerySourceLabelFromUrl(value, relatedCases = []) {
  const raw = gallerySourceUrlWithoutGroupMetadata(value);
  if (!raw) return '';

  const caseSlug = galleryCaseSlugFromSourceUrl(raw);
  if (caseSlug) {
    const matchedCase = (Array.isArray(relatedCases) ? relatedCases : []).find(
      (entry) => String(entry?.slug || '').trim() === caseSlug
    );
    return String(matchedCase?.title || caseSlug).trim();
  }

  try {
    const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, '');

    if (host === 'cneco.education' || host.endsWith('.cneco.education')) return 'CNECO';
    if (host === 'commons.wikimedia.org' || host.endsWith('.commons.wikimedia.org')) {
      return 'Wikimedia Commons';
    }
    if (host === 'societechirorale.com' || host.endsWith('.societechirorale.com')) {
      return 'Société Française de Chirurgie Orale';
    }

    return host;
  } catch {
    return 'Source';
  }
}

/* ===== Session cache helpers ===== */
const SESSION_CACHE_VERSION = 2;
const DOC_LIST_STALE_MS = 60_000;
const SESSION_MAX_AGE_MS = 30 * 60_000;
const SIDEBAR_LIST_STALE_MS = 45_000;
const SIDEBAR_LIST_MAX_AGE_MS = 10 * 60_000;

function readSessionEntry(key, { maxAgeMs = SESSION_MAX_AGE_MS } = {}) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const isEnvelope = parsed?.__cacheVersion === SESSION_CACHE_VERSION && 'data' in parsed;
    const data = isEnvelope ? parsed.data : parsed;
    const fetchedAt = isEnvelope ? Number(parsed.fetchedAt) || 0 : 0;

    if (fetchedAt && Date.now() - fetchedAt > maxAgeMs) {
      sessionStorage.removeItem(key);
      return null;
    }
    return { data, fetchedAt };
  } catch {
    return null;
  }
}

function writeSessionEntry(key, data) {
  if (!key || data === undefined || data === null) return;
  try {
    sessionStorage.setItem(
      key,
      JSON.stringify({ __cacheVersion: SESSION_CACHE_VERSION, fetchedAt: Date.now(), data })
    );
  } catch {}
}

function isSessionEntryFresh(key, staleMs, maxAgeMs = SESSION_MAX_AGE_MS) {
  const entry = readSessionEntry(key, { maxAgeMs });
  return Boolean(entry?.fetchedAt && Date.now() - entry.fetchedAt <= staleMs);
}

function removeSessionEntry(key) {
  try {
    sessionStorage.removeItem(key);
  } catch {}
}

function docNodeKey(slug) {
  return `docnode:${PUB_STATE}:${slug}`;
}
function docItemsKey(chapterSlug) {
  return `doc-items:${PUB_STATE}:${chapterSlug}`;
}
function docSectionsKey(itemSlug) {
  return `doc-sections:${PUB_STATE}:${itemSlug}`;
}
function docSectionsByChapterKey(chapterSlug) {
  return `doc-sectionsByChapter:${PUB_STATE}:${chapterSlug}`;
}
function sidebarListKey(name) {
  return `cd-list:v${SESSION_CACHE_VERSION}:${PUB_STATE}:${name}`;
}

function getDocNodeFromSession(slug) {
  if (!slug) return null;
  return readSessionEntry(docNodeKey(slug))?.data || null;
}
function setDocNodeToSession(slug, data) {
  if (slug && data) writeSessionEntry(docNodeKey(slug), data);
}
function removeDocNodeFromSession(slug) {
  if (slug) removeSessionEntry(docNodeKey(slug));
}
function getDocItemsFromSession(chapterSlug) {
  if (!chapterSlug) return null;
  const data = readSessionEntry(docItemsKey(chapterSlug))?.data;
  return Array.isArray(data) ? data : null;
}
function isDocItemsSessionFresh(chapterSlug) {
  return Boolean(chapterSlug && isSessionEntryFresh(docItemsKey(chapterSlug), DOC_LIST_STALE_MS));
}
function setDocItemsToSession(chapterSlug, list) {
  if (chapterSlug && Array.isArray(list)) writeSessionEntry(docItemsKey(chapterSlug), list);
}
function getDocSectionsForItemFromSession(itemSlug) {
  if (!itemSlug) return null;
  const data = readSessionEntry(docSectionsKey(itemSlug))?.data;
  return Array.isArray(data) ? data : null;
}
function isDocSectionsSessionFresh(itemSlug) {
  return Boolean(itemSlug && isSessionEntryFresh(docSectionsKey(itemSlug), DOC_LIST_STALE_MS));
}
function setDocSectionsForItemToSession(itemSlug, list) {
  if (itemSlug && Array.isArray(list)) writeSessionEntry(docSectionsKey(itemSlug), list);
}
function getDocSectionsByChapterFromSession(chapterSlug) {
  if (!chapterSlug) return null;
  const data = readSessionEntry(docSectionsByChapterKey(chapterSlug))?.data;
  return data && typeof data === 'object' ? data : null;
}
function isDocSectionsByChapterSessionFresh(chapterSlug) {
  return Boolean(chapterSlug && isSessionEntryFresh(docSectionsByChapterKey(chapterSlug), DOC_LIST_STALE_MS));
}
function setDocSectionsByChapterToSession(chapterSlug, map) {
  if (chapterSlug && map) writeSessionEntry(docSectionsByChapterKey(chapterSlug), map);
}
function getSidebarListFromSession(name) {
  const data = readSessionEntry(sidebarListKey(name), { maxAgeMs: SIDEBAR_LIST_MAX_AGE_MS })?.data;
  return Array.isArray(data) ? data : null;
}
function isSidebarListFresh(name) {
  return isSessionEntryFresh(sidebarListKey(name), SIDEBAR_LIST_STALE_MS, SIDEBAR_LIST_MAX_AGE_MS);
}
function setSidebarListToSession(name, list) {
  if (Array.isArray(list)) writeSessionEntry(sidebarListKey(name), list);
}

function safeGetSessionJson(key) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function getParentSlugSafe(node) {
  const p = node?.parent;
  if (!p) return null;
  if (typeof p === 'string') return p;
  if (p?.slug) return p.slug;
  if (p?.data?.attributes?.slug) return p.data.attributes.slug;
  if (p?.data?.slug) return p.data.slug;
  return null;
}

/* ===== Stable sorting for docs (cache + fetch) ===== */
function toOrder(n) {
  const v = Number(n);
  return Number.isFinite(v) ? v : Number.POSITIVE_INFINITY;
}
function sortByOrderThenTitle(a, b) {
  const ao = toOrder(a?.order);
  const bo = toOrder(b?.order);
  if (ao !== bo) return ao - bo;

  const ta = String(a?.title || a?.slug || '');
  const tb = String(b?.title || b?.slug || '');
  return ta.localeCompare(tb, 'fr', { sensitivity: 'base' });
}
function sortListSafe(arr) {
  const list = Array.isArray(arr) ? [...arr] : [];
  list.sort(sortByOrderThenTitle);
  return list;
}

/** construit un chemin à partir d’un basePath ('' ou '/documentation') + segments */
function buildPath(basePath, segments) {
  const cleanBase = (basePath || '').replace(/\/+$/, '');
  const cleanSegs = (segments || []).filter(Boolean).map((s) => String(s).replace(/^\/+|\/+$/g, ''));
  const joined = [cleanBase, ...cleanSegs].filter(Boolean).join('/');
  return '/' + joined.replace(/^\/+/, '');
}

function isDefaultDocsChapter(subjectSlug, chapterSlug) {
  return subjectSlug === DOCS_DEFAULT_SUBJECT_SLUG && chapterSlug === DOCS_DEFAULT_CHAPTER_SLUG;
}

function buildDocPublicPath(
  basePath,
  { subjectSlug, chapterSlug, itemSlug = null, sectionSlug = null }
) {
  const segments = isDefaultDocsChapter(subjectSlug, chapterSlug)
    ? [chapterSlug, itemSlug, sectionSlug]
    : [subjectSlug, chapterSlug, itemSlug, sectionSlug];

  return buildPath(basePath, segments);
}

function hasMeaningfulContentLike(obj) {
  if (!obj) return false;
  if (typeof obj?.content === 'string' && obj.content.trim().length > 0) return true;
  if (typeof obj?.excerpt === 'string' && obj.excerpt.trim().length > 0) return true;
  if (Array.isArray(obj?.qa_blocks) && obj.qa_blocks.length) return true;
  if (Array.isArray(obj?.quiz_blocks) && obj.quiz_blocks.length) return true;
  if (Array.isArray(obj?.gallery) && obj.gallery.length) return true;
  if (Array.isArray(obj?.furtherLinks) && obj.furtherLinks.length) return true;
  if (typeof obj?.credits === 'string' && obj.credits.trim().length > 0) return true;
  if (typeof obj?.references === 'string' && obj.references.trim().length > 0) return true;
  if (typeof obj?.copyright === 'string' && obj.copyright.trim().length > 0) return true;
  return false;
}

function getCreditsMarkdown(item) {
  if (!item) return '';

  const credits = typeof item?.credits === 'string' ? item.credits.trim() : '';
  if (credits) return credits;

  const references = typeof item?.references === 'string' ? item.references.trim() : '';
  const copyright = typeof item?.copyright === 'string' ? item.copyright.trim() : '';

  if (!references && !copyright) return '';

  return [references, copyright].filter(Boolean).join('\n\n');
}

function mergeCreditsMarkdown(...items) {
  const seen = new Set();
  const blocks = [];

  items.forEach((creditItem) => {
    const markdown = getCreditsMarkdown(creditItem);
    if (!markdown) return;

    const dedupeKey = markdown.replace(/\s+/g, ' ').trim();
    if (seen.has(dedupeKey)) return;

    seen.add(dedupeKey);
    blocks.push(markdown);
  });

  return blocks.join('\n\n');
}


function stripOdontoCitationMarker(markdown) {
  return String(markdown || '').replace(
    /<!--\s*odonto-cite:([A-Za-z0-9_:.+\-]+)\s*-->/gi,
    ''
  );
}

function extractOdontoCitationMarkers(markdown) {
  const text = String(markdown || '');
  const out = [];
  const re = /<!--\s*odonto-cite:([A-Za-z0-9_:.+\-]+)\s*-->/gi;
  let match;
  while ((match = re.exec(text))) out.push(match[1]);
  return out;
}

function normalizeCreditEntryKey(markdown) {
  return stripOdontoCitationMarker(markdown)
    .replace(/\s+/g, ' ')
    .trim();
}

// Citations textuelles Pandoc prises en charge :
//   [@citekey]
//   [@citekey1; @citekey2]
const INLINE_CITATION_GROUP_RE = /\[((?:\s*@[A-Za-z0-9_:.+\-]+\s*)(?:;\s*@[A-Za-z0-9_:.+\-]+\s*)*)\]/g;
const INLINE_CITEKEY_RE = /@([A-Za-z0-9_:.+\-]+)/g;

function extractInlineCitationGroupKeys(groupContent) {
  const out = [];
  const text = String(groupContent || '');
  INLINE_CITEKEY_RE.lastIndex = 0;
  let match;

  while ((match = INLINE_CITEKEY_RE.exec(text))) {
    const citekey = String(match[1] || '').trim();
    if (citekey) out.push(citekey);
  }

  return out;
}

function extractInlineContentCitationKeys(markdown) {
  const text = String(markdown || '');
  const out = [];
  INLINE_CITATION_GROUP_RE.lastIndex = 0;
  let match;

  while ((match = INLINE_CITATION_GROUP_RE.exec(text))) {
    out.push(...extractInlineCitationGroupKeys(match[1]));
  }

  return out;
}

function extractOrderedContentReferenceKeys(markdown) {
  const text = String(markdown || '');
  const out = [];
  const re = /\[((?:\s*@[A-Za-z0-9_:.+\-]+\s*)(?:;\s*@[A-Za-z0-9_:.+\-]+\s*)*)\]|data-odonto-cite=["']([^"']+)["']/g;
  let match;

  while ((match = re.exec(text))) {
    if (match[1]) {
      out.push(...extractInlineCitationGroupKeys(match[1]));
      continue;
    }

    const citekey = String(match[2] || '').trim();
    if (citekey) out.push(citekey);
  }

  return out;
}

function renderInlineContentCitations(markdown, numberedCredits) {
  const text = String(markdown || '');
  if (!text || !numberedCredits?.citationNumbers) return text;

  INLINE_CITATION_GROUP_RE.lastIndex = 0;
  return text.replace(INLINE_CITATION_GROUP_RE, (whole, groupContent) => {
    const citekeys = extractInlineCitationGroupKeys(groupContent);
    if (!citekeys.length) return whole;

    const links = citekeys.map((citekey) => {
      const number = numberedCredits.citationNumbers.get(citekey);
      if (!number) return null;
      return `[${number}](#cd-reference-${number})`;
    });

    // Si une référence du groupe n'a pas pu être résolue, on conserve le groupe
    // original plutôt que de produire une citation partielle trompeuse.
    if (links.some((link) => !link)) return whole;

    // Crochets littéraux autour de plusieurs liens Markdown : rendu visuel [1, 2].
    return `\\[${links.join(', ')}\\]`;
  });
}

/**
 * Découpe un bloc de crédits en entrées bibliographiques indépendantes.
 * L'importeur produit généralement des listes Markdown, mais quelques anciennes
 * fiches contiennent encore des paragraphes simples : les deux formes sont gérées.
 */
function splitCreditsMarkdownEntries(markdown) {
  const text = String(markdown || '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];

  const lines = text.split('\n');
  const entries = [];
  let currentList = null;
  let paragraph = [];

  const flushList = () => {
    if (!currentList) return;
    const value = currentList.join('\n').trim();
    if (value) entries.push(value);
    currentList = null;
  };

  const flushParagraph = () => {
    const value = paragraph.join('\n').trim();
    paragraph = [];
    if (value) entries.push(value);
  };

  for (const line of lines) {
    const heading = line.match(/^\s{0,3}#{1,6}\s+/);
    if (heading) {
      flushList();
      flushParagraph();
      continue;
    }

    const listStart = line.match(/^\s{0,3}(?:[-*+]|\d+\.)\s+(.*)$/);
    if (listStart) {
      flushParagraph();
      flushList();
      currentList = [listStart[1]];
      continue;
    }

    if (currentList) {
      if (!line.trim()) {
        currentList.push('');
        continue;
      }

      if (/^\s{2,}/.test(line)) {
        currentList.push(line.replace(/^\s{2,4}/, ''));
        continue;
      }

      flushList();
    }

    if (!line.trim()) {
      flushParagraph();
      continue;
    }

    paragraph.push(line);
  }

  flushList();
  flushParagraph();

  return entries.filter(Boolean);
}

function parseGalleryReferenceMarker(value) {
  const group = galleryGroupKeyFromSourceUrl(value);
  const raw = gallerySourceUrlWithoutGroupMetadata(value);

  if (!raw) {
    return group ? { kind: 'group', key: '', group } : null;
  }

  if (!raw.startsWith('#odonto-')) return null;

  const cite = raw.match(/^#odonto-cite=([^#&]+)$/i);
  if (cite) {
    return {
      kind: 'citation',
      key: decodeGalleryMetadataValue(cite[1]),
      group,
    };
  }

  const caseMatch = raw.match(/^#odonto-case=([^#&]+)$/i);
  if (caseMatch) {
    return {
      kind: 'case',
      key: decodeGalleryMetadataValue(caseMatch[1]),
      group,
    };
  }

  return group ? { kind: 'group', key: '', group } : null;
}

function collectGalleryReferenceRequests(galleryItems = []) {
  const citations = new Set();
  const cases = new Set();

  (Array.isArray(galleryItems) ? galleryItems : []).forEach((galleryItem) => {
    const marker = parseGalleryReferenceMarker(galleryItem?.sourceUrl);
    if (!marker?.key) return;

    if (marker.kind === 'citation') citations.add(marker.key);
    if (marker.kind === 'case') cases.add(marker.key);
  });

  return { citations, cases };
}

function buildNumberedPathologyCredits(displayItem, relatedCases = [], galleryItems = [], contentMarkdown = '') {
  const entries = [];
  const seen = new Map();
  const citationNumbers = new Map();
  const caseNumbers = new Map();

  const addEntry = (markdown, owner = null) => {
    const markers = extractOdontoCitationMarkers(markdown);
    const visibleMarkdown = stripOdontoCitationMarker(markdown).trim();
    if (!visibleMarkdown) return null;

    const key = normalizeCreditEntryKey(visibleMarkdown);
    let entry = seen.get(key);

    if (!entry) {
      entry = {
        markdown: visibleMarkdown,
        citekeys: new Set(),
        caseSlugs: new Set(),
        number: null,
        id: null,
      };
      seen.set(key, entry);
      entries.push(entry);
    }

    markers.forEach((citekey) => {
      if (citekey) entry.citekeys.add(citekey);
    });

    if (owner?.kind === 'case' && owner.slug) {
      entry.caseSlugs.add(owner.slug);
    }

    return entry;
  };

  // Les crédits propres à la fiche restent visibles, mais ne reçoivent
  // aucun numéro s'ils ne sont pas effectivement appelés par la galerie.
  splitCreditsMarkdownEntries(getCreditsMarkdown(displayItem)).forEach((entry) => {
    addEntry(entry, { kind: 'pathology' });
  });

  // V19 : les crédits d'un cas associé ne sont intégrés que si une image
  // de la galerie le désigne explicitement comme source via "case:" / "Cas".
  // Un cas simplement listé dans « Cas cliniques associés » ne pollue donc
  // plus « Sources et crédits ».
  const requestedGalleryReferences = collectGalleryReferenceRequests(galleryItems);

  (Array.isArray(relatedCases) ? relatedCases : []).forEach((caseItem) => {
    const slug = String(caseItem?.slug || '').trim();
    if (!slug || !requestedGalleryReferences.cases.has(slug)) return;

    const caseEntries = splitCreditsMarkdownEntries(getCreditsMarkdown(caseItem));

    caseEntries.forEach((entry, index) => {
      addEntry(entry, index === 0 ? { kind: 'case', slug } : null);
    });
  });

  const findEntryForGalleryMarker = (marker) => {
    if (!marker?.key) return null;

    if (marker.kind === 'citation') {
      return entries.find((entry) => entry.citekeys.has(marker.key)) || null;
    }

    if (marker.kind === 'case') {
      return entries.find((entry) => entry.caseSlugs.has(marker.key)) || null;
    }

    return null;
  };

  // V17 : ordre bibliographique = ordre de première citation dans le contenu,
  // puis ordre visuel de la galerie. Une source non appelée reste sans numéro.
  //
  // Cela permet par exemple :
  //   ... plusieurs semaines[@brunello...] -> [1]
  // puis les images de galerie -> [2], [3], etc.
  let nextNumber = 1;

  // V24 : l'ordre bibliographique tient compte à la fois des citations
  // textuelles [@citekey] et des images enrichies data-odonto-cite présentes
  // dans le contenu Atlas (notamment dans les clinicalLayout gallery).
  extractOrderedContentReferenceKeys(contentMarkdown).forEach((citekey) => {
    const entry = entries.find((candidate) => candidate.citekeys.has(citekey));
    if (!entry) return;

    if (!entry.number) {
      entry.number = nextNumber++;
      entry.id = `cd-reference-${entry.number}`;
    }

    if (!citationNumbers.has(citekey)) {
      citationNumbers.set(citekey, entry.number);
    }
  });

  // Les images viennent après le corps de la fiche dans l'ordre de lecture.
  // Deux images renvoyant à la même source gardent le même numéro.
  (Array.isArray(galleryItems) ? galleryItems : []).forEach((galleryItem) => {
    const marker = parseGalleryReferenceMarker(galleryItem?.sourceUrl);
    if (!marker?.key) return;

    const entry = findEntryForGalleryMarker(marker);
    if (!entry) return;

    if (!entry.number) {
      entry.number = nextNumber++;
      entry.id = `cd-reference-${entry.number}`;
    }

    if (marker.kind === 'citation' && !citationNumbers.has(marker.key)) {
      citationNumbers.set(marker.key, entry.number);
    }

    if (marker.kind === 'case' && !caseNumbers.has(marker.key)) {
      caseNumbers.set(marker.key, entry.number);
    }
  });

  // Les références sans numéro (par exemple une source textuelle qui
  // n'est pas encore citée dans le contenu) restent en premier, dans leur
  // ordre éditorial. Les références appelées par la galerie sont ensuite
  // rangées selon leur numéro afin que « Sources et crédits » reflète
  // exactement l'ordre des images.
  const unnumberedEntries = entries.filter((entry) => !entry.number);
  const numberedEntries = entries
    .filter((entry) => entry.number)
    .sort((a, b) => a.number - b.number);

  return {
    entries: [...unnumberedEntries, ...numberedEntries].map(({ citekeys, caseSlugs, ...entry }) => entry),
    citationNumbers,
    caseNumbers,
  };
}


function extractDocumentationFigureLocators(markdown) {
  const text = String(markdown || '');
  const values = [];
  const re = /\bFigures?\s+([^.\n]+)\./gi;
  let match;

  while ((match = re.exec(text))) {
    String(match[1] || '')
      .split(/\s*(?:,|;|\bet\b|&)\s*/i)
      .map((value) => value.trim())
      .filter(Boolean)
      .forEach((value) => values.push(value));
  }

  return values;
}

function stripDocumentationFigureLocators(markdown) {
  return String(markdown || '')
    .replace(/\bFigures?\s+[^.\n]+\.\s*/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatDocumentationFigureLocators(values = []) {
  const unique = [];
  const seen = new Set();

  values.forEach((rawValue) => {
    const value = String(rawValue || '').trim();
    if (!value) return;
    const key = value.toLocaleLowerCase('fr');
    if (seen.has(key)) return;
    seen.add(key);
    unique.push(value);
  });

  unique.sort((a, b) =>
    a.localeCompare(b, 'fr', { numeric: true, sensitivity: 'base' })
  );

  if (!unique.length) return '';
  if (unique.length === 1) return `Figure ${unique[0]}.`;
  if (unique.length === 2) return `Figures ${unique[0]} et ${unique[1]}.`;
  return `Figures ${unique.slice(0, -1).join(', ')} et ${unique[unique.length - 1]}.`;
}

function mergeDocumentationCreditMarkdown(currentMarkdown, incomingMarkdown) {
  const current = String(currentMarkdown || '').trim();
  const incoming = String(incomingMarkdown || '').trim();
  if (!current) return incoming;
  if (!incoming) return current;
  if (normalizeCreditEntryKey(current) === normalizeCreditEntryKey(incoming)) return current;

  const currentBase = normalizeCreditEntryKey(stripDocumentationFigureLocators(current));
  const incomingBase = normalizeCreditEntryKey(stripDocumentationFigureLocators(incoming));

  // Le cas visé est une même référence bibliographique répétée dans plusieurs
  // sous-sections avec des localisateurs de figures différents.
  if (!currentBase || currentBase !== incomingBase) return current;

  const currentLocators = extractDocumentationFigureLocators(current);
  const incomingLocators = extractDocumentationFigureLocators(incoming);
  const mergedLocator = formatDocumentationFigureLocators([
    ...currentLocators,
    ...incomingLocators,
  ]);

  if (!mergedLocator) return current;

  const template = currentLocators.length ? current : incoming;
  let replaced = false;

  return template
    .replace(/\bFigures?\s+[^.\n]+\.\s*/gi, (whole) => {
      if (replaced) return '';
      replaced = true;
      return `${mergedLocator} `;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function documentationCreditIdentityKeys(markdown, markers = []) {
  const text = String(markdown || '');
  const visibleMarkdown = stripOdontoCitationMarker(text).trim();
  const keys = [];

  // DOI = identité bibliographique la plus robuste lorsque le même article
  // est crédité avec des localisateurs différents (Figure 5 / Figures 6 et 7).
  const doiLink = visibleMarkdown.match(/https?:\/\/(?:dx\.)?doi\.org\/([^\s)>\]]+)/i);
  const doiText = visibleMarkdown.match(/\bdoi\s*:\s*(10\.\d{4,9}\/[^\s;,)]+)/i);
  const doi = String(doiLink?.[1] || doiText?.[1] || '')
    .replace(/[.]+$/, '')
    .trim()
    .toLocaleLowerCase('fr');
  if (doi) keys.push(`doi:${doi}`);

  (Array.isArray(markers) ? markers : []).forEach((citekey) => {
    const key = String(citekey || '').trim().toLocaleLowerCase('fr');
    if (key) keys.push(`cite:${key}`);
  });

  // Repli : même texte bibliographique une fois le localisateur de figure retiré.
  // Cela couvre aussi les anciennes entrées qui auraient perdu leur marqueur HTML.
  const base = normalizeCreditEntryKey(stripDocumentationFigureLocators(visibleMarkdown));
  if (base) keys.push(`base:${base}`);

  return [...new Set(keys)];
}

function buildNumberedDocumentationCredits(nodes = []) {
  const orderedNodes = (Array.isArray(nodes) ? nodes : []).filter(Boolean);
  const entries = [];
  const seen = new Map();
  const citationNumbers = new Map();

  const addEntry = (markdown) => {
    const markers = extractOdontoCitationMarkers(markdown);
    const visibleMarkdown = stripOdontoCitationMarker(markdown).trim();
    if (!visibleMarkdown) return null;

    const identityKeys = documentationCreditIdentityKeys(markdown, markers);
    let entry = null;

    for (const key of identityKeys) {
      const existing = seen.get(key);
      if (existing) {
        entry = existing;
        break;
      }
    }

    if (!entry) {
      entry = {
        markdown: visibleMarkdown,
        citekeys: new Set(),
        number: null,
        id: null,
      };
      entries.push(entry);
    } else {
      entry.markdown = mergeDocumentationCreditMarkdown(entry.markdown, visibleMarkdown);
    }

    markers.forEach((citekey) => {
      if (citekey) entry.citekeys.add(citekey);
    });

    // Toutes les identités connues renvoient désormais vers l'entrée fusionnée.
    identityKeys.forEach((key) => seen.set(key, entry));

    return entry;
  };

  // Bibliographie commune : d'abord les crédits de l'ITEM, puis ceux des
  // sections dans leur ordre éditorial. Une même source est fusionnée même si
  // ses localisateurs diffèrent selon les sous-sections.
  orderedNodes.forEach((node) => {
    splitCreditsMarkdownEntries(getCreditsMarkdown(node)).forEach(addEntry);
  });

  let nextNumber = 1;

  // Numérotation commune : ordre réel de première apparition dans le contenu
  // de l'ITEM, puis section 1, section 2, etc.
  orderedNodes.forEach((node) => {
    extractOrderedContentReferenceKeys(node?.content || '').forEach((citekey) => {
      const entry = entries.find((candidate) => candidate.citekeys.has(citekey));
      if (!entry) return;

      if (!entry.number) {
        entry.number = nextNumber++;
        entry.id = `cd-reference-${entry.number}`;
      }

      if (!citationNumbers.has(citekey)) {
        citationNumbers.set(citekey, entry.number);
      }
    });
  });

  const unnumberedEntries = entries.filter((entry) => !entry.number);
  const numberedEntries = entries
    .filter((entry) => entry.number)
    .sort((a, b) => a.number - b.number);

  return {
    entries: [...unnumberedEntries, ...numberedEntries].map(({ citekeys, ...entry }) => entry),
    citationNumbers,
  };
}

function galleryReferenceNumber(galleryItem, numberedCredits) {
  const marker = parseGalleryReferenceMarker(galleryItem?.sourceUrl);
  if (!marker || !numberedCredits) return null;

  if (marker.kind === 'citation') {
    return numberedCredits.citationNumbers.get(marker.key) || null;
  }

  if (marker.kind === 'case') {
    return numberedCredits.caseNumbers.get(marker.key) || null;
  }

  return null;
}

function flashReferenceEntry(referenceNumber) {
  if (!referenceNumber || typeof document === 'undefined') return;

  const target = document.getElementById(`cd-reference-${referenceNumber}`);
  if (!target) return;

  target.classList.remove('is-reference-highlighted');
  // Force un recalcul afin que l'animation reparte même si l'utilisateur
  // reclique immédiatement sur le même numéro.
  void target.offsetWidth;
  target.classList.add('is-reference-highlighted');

  window.setTimeout(() => {
    target.classList.remove('is-reference-highlighted');
  }, 2400);
}

function NumberedCreditsList({ model, Markdown }) {
  if (!model?.entries?.length) return null;

  return (
    <div className="cd-reference-list">
      {model.entries.map((entry, index) => {
        const isNumbered = Boolean(entry.number && entry.id);

        return (
          <div
            key={entry.id || `cd-reference-plain-${index}`}
            id={isNumbered ? entry.id : undefined}
            className={[
              'cd-reference-entry',
              isNumbered ? 'is-numbered' : 'is-unnumbered',
            ].join(' ')}
          >
            {isNumbered && (
              <span className="cd-reference-number" aria-hidden="true">
                [{entry.number}]
              </span>
            )}
            <div className="cd-reference-body">
              <Markdown>{entry.markdown}</Markdown>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* =========================
   Icône des cas cliniques associés
   ========================= */
function AssociatedCaseIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M6.5 3.5h7.2L18 7.8V20a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 5 20V5a1.5 1.5 0 0 1 1.5-1.5Z" />
      <path d="M13.5 3.8V8h4.2" />
      <path d="M11.5 11v6" />
      <path d="M8.5 14h6" />
    </svg>
  );
}

/* =========================
   Page
   ========================= */

export default function CaseDetail(props) {
  const params = useParams();
  const location = useLocation();

  const kind = props?.kind || null;
  const embedded = props?.embedded === true;

  // basePath docs: '/documentation' OU '' (URL courte)
  const docBasePath =
    typeof props?.basePath === 'string'
      ? props.basePath
      : location.pathname === '/documentation' || location.pathname.startsWith('/documentation/')
        ? '/documentation'
        : '';

  // DOC slugs
  const subjectSlug = props?.subjectSlug ?? params.subjectSlug ?? null;
  const chapterSlug = props?.chapterSlug ?? params.chapterSlug ?? null;
  const docItemSlug = props?.itemSlug ?? params.itemSlug ?? null;
  const docSectionSlug = props?.sectionSlug ?? params.sectionSlug ?? null;

  // doc: si router a explicitement envoyé kind="doc", c’est la source de vérité
  const isDocNamespace =
    kind === 'doc' ||
    (location.pathname.startsWith('/documentation') && Boolean(subjectSlug && chapterSlug && docItemSlug));

  const isDocItemPage = isDocNamespace && !docSectionSlug;
  const docDisplaySlug = isDocNamespace ? (docSectionSlug || docItemSlug) : null;

  // CASE slugs
  const pathologySlug = !isDocNamespace ? (props?.pathologySlug ?? params.pathologySlug ?? null) : null;
  const caseSlug = !isDocNamespace && !embedded
    ? (props?.caseSlug ?? params.caseSlug ?? props?.slug ?? params.slug ?? null)
    : null;

  const isPresentationNamespace = Boolean(pathologySlug);
  const isPathologyPage = isPresentationNamespace && !caseSlug;
  const isCaseInPathology = isPresentationNamespace && Boolean(caseSlug);
  const isPlainCase = !isPresentationNamespace && !isDocNamespace;

  // Une fiche intégrée appartient à la catégorie, pas à l'état de navigation
  // d'une ancienne fiche (location.state peut avoir été conservé par le routeur).
  const navCrumb = embedded ? null : location.state?.breadcrumb || null;
  const pre = embedded ? props.generalItem : location.state?.prefetch || null;

  const expectedSlug = useMemo(() => {
    if (isDocNamespace) return docDisplaySlug;
    if (isPathologyPage) return pathologySlug;
    if (isCaseInPathology) return caseSlug;
    return caseSlug;
  }, [isDocNamespace, docDisplaySlug, isPathologyPage, pathologySlug, isCaseInPathology, caseSlug]);

  const provisional = useMemo(() => {
    if (!pre || !expectedSlug) return null;
    return pre.slug === expectedSlug ? pre : null;
  }, [pre, expectedSlug]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshToken, setRefreshToken] = useState(0);
  const lastVisibilityRefreshRef = useRef(Date.now());

  // Quand on revient du back-office Strapi (autre onglet), revalide la fiche.
  useEffect(() => {
    const requestRefresh = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastVisibilityRefreshRef.current < 10_000) return;
      lastVisibilityRefreshRef.current = now;
      setRefreshToken((v) => v + 1);
    };

    window.addEventListener('focus', requestRefresh);
    document.addEventListener('visibilitychange', requestRefresh);
    return () => {
      window.removeEventListener('focus', requestRefresh);
      document.removeEventListener('visibilitychange', requestRefresh);
    };
  }, []);

  // item = dernier résultat (cache/provisional/fetch) pour le slug attendu
  const [item, setItem] = useState(() => {
    const key = expectedSlug;
    if (!key) return null;

    if (isDocNamespace) return getDocNodeFromSession(key) || (hasMeaningfulContentLike(provisional) ? provisional : null);
    if (isPathologyPage)
      return getPathologyFromCache(key, { publicationState: PUB_STATE }) || (hasMeaningfulContentLike(provisional) ? provisional : null);
    return getCaseFromCache(key, { publicationState: PUB_STATE }) || (hasMeaningfulContentLike(provisional) ? provisional : null);
  });

  // displayItem = ce qui reste affiché tant que le nouveau n’est pas prêt (stale-while-revalidate)
  const [displayItem, setDisplayItem] = useState(() => item || null);
  const [isReplacing, setIsReplacing] = useState(false);

  const itemMatchesRoute = Boolean(item?.slug && expectedSlug && item.slug === expectedSlug);
  const displayMatchesRoute = Boolean(displayItem?.slug && expectedSlug && displayItem.slug === expectedSlug);

  // DOC: sections du current ITEM affiché (pas celui en cours de fetch)
  const [docCurrentItemSections, setDocCurrentItemSections] = useState(() => {
    if (!isDocNamespace || !docItemSlug) return [];
    return getDocSectionsForItemFromSession(docItemSlug) || [];
  });

  // parent pathology (utile sur /atlas/:patho/:case) - pour l’affichage courant
  const [parentPathology, setParentPathology] = useState(() => {
    if (!isCaseInPathology || !pathologySlug) return null;
    return getPathologyFromCache(pathologySlug, { publicationState: PUB_STATE }) || null;
  });

  // Taxonomie centrale Atlas : source des badges généraux hérités.
  const [atlasTaxonomy, setAtlasTaxonomy] = useState(() => atlasTaxonomyCache);

  useEffect(() => {
    if (!isPresentationNamespace || (embedded && props.taxonomy)) return undefined;

    let ignore = false;
    loadAtlasTaxonomy({ force: refreshToken > 0 })
      .then((taxonomy) => {
        if (!ignore && taxonomy) setAtlasTaxonomy(taxonomy);
      })
      // Une indisponibilité de la taxonomie ne doit jamais bloquer la fiche :
      // les badges custom Strapi restent utilisables seuls en secours.
      .catch(() => {});

    return () => {
      ignore = true;
    };
  }, [isPresentationNamespace, refreshToken, embedded, props.taxonomy]);

  // stableType seulement pour les cas classiques (affichage)
  const [stableType, setStableType] = useState(() => {
    if (!isPlainCase) return null;
    return getCaseFromCache(caseSlug, { publicationState: PUB_STATE })?.type || provisional?.type || null;
  });

  useEffect(() => {
    if (isPlainCase && displayItem?.type) setStableType(displayItem.type);
  }, [displayItem?.type, isPlainCase]);

  // Dès que l’URL change, on garde l’ancien affichage et on marque "remplacement en cours"
  useEffect(() => {
    if (!expectedSlug) return;
    if (!displayItem?.slug) {
      setIsReplacing(true);
      return;
    }
    if (displayItem.slug !== expectedSlug) setIsReplacing(true);
  }, [expectedSlug, displayItem?.slug]);

  // Quand le bon item est prêt, on "commit" dans displayItem d’un coup
  useEffect(() => {
    if (itemMatchesRoute && item) {
      setDisplayItem(item);
      setIsReplacing(false);
    }
  }, [itemMatchesRoute, item]);

  // ---------- loaders ----------
  async function loadCaseBySlug(slugToLoad, { signal } = {}) {
    const loadOnce = ({ withQa, withQuiz }) =>
      strapiFetch(CASES_ENDPOINT, {
        params: {
          filters: { slug: { $eq: slugToLoad } },
          locale: 'all',
          publicationState: PUB_STATE,
          populate: {
            cover: { fields: ['url', 'formats', 'alternativeText', 'name'] },
            ...(withQa ? { qa_blocks: { populate: '*' } } : {}),
            ...(withQuiz ? { quiz_blocks: { populate: { propositions: true } } } : {}),
          },
          fields: ['title', 'slug', 'type', 'excerpt', 'content', 'updatedAt', 'credits', 'references', 'copyright'],
          pagination: { page: 1, pageSize: 1 },
        },
        options: signal ? { signal } : undefined,
      });

    let res;
    try {
      res = await loadOnce({ withQa: true, withQuiz: true });
    } catch (err) {
      const msg = err?.message || '';
      const qaInvalid = /Invalid key qa_blocks/i.test(msg);
      const quizInvalid = /Invalid key quiz_blocks/i.test(msg);

      if (qaInvalid || quizInvalid) {
        res = await loadOnce({ withQa: !qaInvalid, withQuiz: !quizInvalid });
      } else {
        throw err;
      }
    }

    const node = Array.isArray(res?.data) ? res.data[0] : null;
    const attrs = normalizeEntity(node);
    if (!attrs) return null;

    const coverAttr = attrs?.cover?.data?.attributes || attrs?.cover || null;
    const coverFullUrl = imgUrl(coverAttr, 'original') || null;
    const coverUrl = imgUrl(coverAttr, 'large') || imgUrl(coverAttr, 'medium') || coverFullUrl;
    const coverAlt = coverAttr?.alternativeText || attrs?.title || coverAttr?.name || '';

    return {
      ...attrs,
      coverUrl: coverUrl || null,
      coverFullUrl: coverFullUrl || coverUrl || null,
      coverAlt,
    };
  }

  async function loadPathologyBySlug(slugToLoad, { withCases = true, signal } = {}) {
    const loadOnce = ({ withQa, withQuiz, withCases: withCasesInner, withGallery, withAliases }) =>
      strapiFetch(PATHO_ENDPOINT, {
        params: {
          filters: { slug: { $eq: slugToLoad } },
          locale: 'all',
          publicationState: PUB_STATE,
          populate: {
            cover: { fields: ['url', 'formats', 'alternativeText', 'name'] },
            badges: { fields: ['label', 'variant'] }, // badges custom de la fiche
            classification: {
              fields: ['categoryId', 'subcategoryId', 'subdivisionId'],
            },
            ...(withAliases ? { aliases: { fields: ['name'] } } : {}),
            ...(withGallery
              ? {
                  gallery: {
                    fields: ['alt', 'caption', 'credit', 'sourceUrl', 'title'],
                    populate: {
                      image: {
                        fields: ['url', 'formats', 'alternativeText', 'caption', 'name'],
                      },
                    },
                  },
                }
              : {}),
            ...(withQa ? { qa_blocks: { populate: '*' } } : {}),
            ...(withQuiz ? { quiz_blocks: { populate: { propositions: true } } } : {}),
            ...(withCasesInner
              ? {
                  cases: {
                    fields: [
                      'title',
                      'slug',
                      'excerpt',
                      'type',
                      'credits',
                      'references',
                      'copyright',
                    ],
                    populate: { cover: { fields: ['url', 'formats'] } },
                    sort: ['slug:asc'],
                  },
                }
              : {}),
          },
          fields: [
            'title',
            'slug',
            'excerpt',
            'content',
            'updatedAt',
            'credits',
            'references',
            'copyright',
            'furtherLinks',
          ],
          pagination: { page: 1, pageSize: 1 },
        },
        options: signal ? { signal } : undefined,
      });

    let res;
    try {
      res = await loadOnce({ withQa: true, withQuiz: true, withCases, withGallery: true, withAliases: true });
    } catch (err) {
      const msg = err?.message || '';
      const qaInvalid = /Invalid key qa_blocks/i.test(msg);
      const quizInvalid = /Invalid key quiz_blocks/i.test(msg);
      const casesInvalid = /Invalid key cases/i.test(msg);
      const galleryInvalid = /Invalid key gallery/i.test(msg);
      const aliasesInvalid = /Invalid key aliases/i.test(msg);

      if (qaInvalid || quizInvalid || casesInvalid || galleryInvalid || aliasesInvalid) {
        res = await loadOnce({
          withQa: !qaInvalid,
          withQuiz: !quizInvalid,
          withCases: withCases && !casesInvalid,
          withGallery: !galleryInvalid,
          withAliases: !aliasesInvalid,
        });
      } else {
        throw err;
      }
    }

    const node = Array.isArray(res?.data) ? res.data[0] : null;
    const attrs = normalizeEntity(node);
    if (!attrs) return null;

    const coverAttr = attrs?.cover?.data?.attributes || attrs?.cover || null;
    const coverFullUrl = imgUrl(coverAttr, 'original') || null;
    const coverUrl = imgUrl(coverAttr, 'large') || imgUrl(coverAttr, 'medium') || coverFullUrl;
    const coverAlt = coverAttr?.alternativeText || attrs?.title || coverAttr?.name || '';

    const rel = normalizeRelationArray(attrs?.cases).map((c) => {
      const cCoverAttr = c?.cover?.data?.attributes || c?.cover || null;
      const cCoverUrl = imgUrl(cCoverAttr, 'medium') || imgUrl(cCoverAttr, 'thumbnail') || imgUrl(cCoverAttr) || null;
      return { ...c, coverUrl: cCoverUrl || null };
    });

    const gallery = normalizeGalleryList(attrs?.gallery, attrs?.title || slugToLoad);
    const aliases = normalizeAliasesList(attrs?.aliases, attrs?.title || slugToLoad);
    const furtherLinks = normalizeFurtherLinksList(attrs?.furtherLinks);

    return {
      ...attrs,
      coverUrl: coverUrl || null,
      coverFullUrl: coverFullUrl || coverUrl || null,
      coverAlt,
      cases: rel,
      gallery,
      aliases,
      furtherLinks,
    };
  }

  async function loadDocNodeBySlug(slugToLoad, { signal } = {}) {
    const res = await strapiFetch(DOCS_ENDPOINT, {
      params: {
        filters: { slug: { $eq: slugToLoad } },
        locale: 'all',
        publicationState: PUB_STATE,
        populate: {
          cover: { fields: ['url', 'formats', 'alternativeText', 'name'] },
          parent: {
            fields: ['title', 'slug', 'level', 'content', 'credits', 'references', 'copyright', 'sectionsHeading', 'order'],
            populate: {
              parent: {
                fields: ['title', 'slug', 'level'],
                populate: {
                  parent: { fields: ['title', 'slug', 'level'] },
                },
              },
            },
          },
        },
        fields: ['title', 'slug', 'level', 'excerpt', 'content', 'updatedAt', 'credits', 'references', 'copyright', 'sectionsHeading', 'order'],
        pagination: { page: 1, pageSize: 1 },
      },
      options: signal ? { signal } : undefined,
    });

    const node = Array.isArray(res?.data) ? res.data[0] : null;
    const attrs = normalizeEntity(node);
    if (!attrs) return null;

    const coverAttr = attrs?.cover?.data?.attributes || attrs?.cover || null;
    const coverFullUrl = imgUrl(coverAttr, 'original') || null;
    const coverUrl = imgUrl(coverAttr, 'large') || imgUrl(coverAttr, 'medium') || coverFullUrl;
    const coverAlt = coverAttr?.alternativeText || attrs?.title || coverAttr?.name || '';

    return {
      ...attrs,
      coverUrl: coverUrl || null,
      coverFullUrl: coverFullUrl || coverUrl || null,
      coverAlt,
    };
  }

  async function loadDocSectionsForItem(itemSlugToLoad, { signal, force = false } = {}) {
    if (!itemSlugToLoad) return [];

    const cached = getDocSectionsForItemFromSession(itemSlugToLoad);
    if (!force && cached && isDocSectionsSessionFresh(itemSlugToLoad)) return sortListSafe(cached);

    const res = await strapiFetch(DOCS_ENDPOINT, {
      params: {
        locale: 'all',
        publicationState: PUB_STATE,
        filters: { level: { $eq: 'section' }, parent: { slug: { $eq: itemSlugToLoad } } },
        fields: ['title', 'slug', 'level', 'excerpt', 'content', 'credits', 'references', 'copyright', 'updatedAt', 'order'],
        populate: { cover: { fields: ['url', 'formats'] } },
        sort: ['order:asc', 'title:asc'],
        pagination: { page: 1, pageSize: 500 },
      },
      options: signal ? { signal } : undefined,
    });

    const rows = Array.isArray(res?.data) ? res.data : [];
    const normalized = rows.map(normalizeEntity).filter(Boolean).filter((it) => it.slug);

    const cooked = normalized.map((s) => {
      const coverAttr = s?.cover?.data?.attributes || s?.cover || null;
      const coverUrl = imgUrl(coverAttr, 'medium') || imgUrl(coverAttr, 'thumbnail') || imgUrl(coverAttr) || null;
      return { ...s, coverUrl: coverUrl || null };
    });

    const sorted = sortListSafe(cooked);
    setDocSectionsForItemToSession(itemSlugToLoad, sorted);
    return sorted;
  }

  // ---------- main load : affichage instantané + revalidation annulable ----------
  useEffect(() => {
    let ignore = false;
    const controller = new AbortController();

    const slugToLoad = expectedSlug;
    if (!slugToLoad) {
      setItem(null);
      setDisplayItem(null);
      setError('Slug manquant.');
      setLoading(false);
      setIsReplacing(false);
      return () => controller.abort();
    }

    setError('');

    const cached = isDocNamespace
      ? getDocNodeFromSession(slugToLoad)
      : isPathologyPage
        ? getPathologyFromCache(slugToLoad, { publicationState: PUB_STATE })
        : getCaseFromCache(slugToLoad, { publicationState: PUB_STATE });

    // Paint instantané depuis le cache, mais une requête réseau reste lancée.
    if (cached?.slug === slugToLoad) {
      setItem(cached);
      setDisplayItem(cached);
      setIsReplacing(false);
      setLoading(false);
    } else {
      setItem(provisional?.slug === slugToLoad && hasMeaningfulContentLike(provisional) ? provisional : null);
      setLoading(true);
    }

    const markMissing = (message) => {
      if (isDocNamespace) {
        removeDocNodeFromSession(slugToLoad);
        if (docItemSlug) {
          removeSessionEntry(docSectionsKey(docItemSlug));
          setDocCurrentItemSections([]);
        }
      } else if (isPathologyPage) {
        deletePathologyFromCache(slugToLoad, { publicationState: PUB_STATE });
        setParentPathology(null);
      } else {
        deleteCaseFromCache(slugToLoad, { publicationState: PUB_STATE });
      }

      setItem(null);
      setDisplayItem(null);
      setIsReplacing(false);
      setError(message);
    };

    async function load() {
      try {
        if (isDocNamespace) {
          const fullDoc = await loadDocNodeBySlug(slugToLoad, { signal: controller.signal });
          if (ignore) return;
          if (!fullDoc) {
            markMissing('Document introuvable ou non publié.');
            return;
          }

          setItem(fullDoc);
          setDocNodeToSession(slugToLoad, fullDoc);

          if (docItemSlug) {
            // V22 : l'ensemble des sections est chargé aussi sur une page
            // de section, afin que toutes les pages d'un même ITEM partagent
            // exactement la même bibliographie et la même numérotation.
            const secs = await loadDocSectionsForItem(docItemSlug, { signal: controller.signal, force: true });
            if (!ignore) setDocCurrentItemSections(secs);
          }
          return;
        }

        if (isPathologyPage) {
          const fullPatho = await loadPathologyBySlug(pathologySlug, {
            withCases: true,
            signal: controller.signal,
          });
          if (ignore) return;
          if (!fullPatho) {
            markMissing('Pathologie introuvable ou non publiée.');
            return;
          }

          setItem(fullPatho);
          setPathologyToCache(pathologySlug, fullPatho, { publicationState: PUB_STATE });
          return;
        }

        if (isCaseInPathology) {
          const parentPromise = pathologySlug
            ? prefetchPathology(pathologySlug, { publicationState: PUB_STATE }).catch(() => null)
            : Promise.resolve(null);

          const fullCase = await loadCaseBySlug(caseSlug, { signal: controller.signal });
          if (ignore) return;
          if (!fullCase) {
            markMissing('Cas introuvable ou non publié.');
            return;
          }

          // Le cas s'affiche sans attendre le chargement de la pathologie parente.
          setItem(fullCase);
          setCaseToCache(caseSlug, fullCase, { publicationState: PUB_STATE });

          parentPromise.then((parent) => {
            if (ignore) return;
            if (parent) setParentPathology(parent);
            else if (pathologySlug) {
              const fromCache = getPathologyFromCache(pathologySlug, { publicationState: PUB_STATE });
              if (fromCache) setParentPathology(fromCache);
            }
          });
          return;
        }

        const full = await loadCaseBySlug(caseSlug, { signal: controller.signal });
        if (ignore) return;
        if (!full) {
          markMissing('Cas introuvable ou non publié.');
          return;
        }

        setItem(full);
        setCaseToCache(caseSlug, full, { publicationState: PUB_STATE });
      } catch (e) {
        if (!ignore && !isAbortError(e)) setError(e?.message || 'Erreur de chargement');
      } finally {
        if (!ignore) setLoading(false);
      }
    }

    load();
    return () => {
      ignore = true;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    expectedSlug,
    refreshToken,
    isDocNamespace,
    isDocItemPage,
    docItemSlug,
    docSectionSlug,
    pathologySlug,
    caseSlug,
    isPathologyPage,
    isCaseInPathology,
  ]);

  // ---------- type + labels (basés sur l’affichage) ----------
  const effectiveType = useMemo(() => {
    if (isDocNamespace) return 'doc';
    if (isPresentationNamespace) return 'presentation';
    return displayItem?.type || provisional?.type || stableType || null;
  }, [isDocNamespace, isPresentationNamespace, displayItem?.type, provisional?.type, stableType]);

  const typeLabel = useMemo(() => {
    if (effectiveType === 'qa') return 'Q/R';
    if (effectiveType === 'quiz') return 'Quiz';
    if (effectiveType === 'presentation') return 'Présentation';
    if (effectiveType === 'doc') return 'Documentation';
    return 'Cas clinique';
  }, [effectiveType]);

  const qaList = !isDocNamespace && Array.isArray(displayItem?.qa_blocks) ? displayItem.qa_blocks : [];
  const quizList = !isDocNamespace && Array.isArray(displayItem?.quiz_blocks) ? displayItem.quiz_blocks : [];

  const pathologyGallery = useMemo(() => {
    if (!isPathologyPage) return [];
    return Array.isArray(displayItem?.gallery) ? displayItem.gallery : [];
  }, [isPathologyPage, displayItem?.gallery]);

  const pathologyGalleryLayoutUnits = useMemo(
    () => buildGalleryLayoutUnits(pathologyGallery),
    [pathologyGallery]
  );

  const pathologyGalleryLayoutRows = useMemo(
    () => buildGalleryLayoutRows(pathologyGalleryLayoutUnits),
    [pathologyGalleryLayoutUnits]
  );

  const pathologyGalleryRowsRef = useGalleryRowCaptionEqualizer(pathologyGalleryLayoutRows);

  const pathologyGalleryGroupRuns = useMemo(
    () => pathologyGalleryLayoutUnits.filter((unit) => unit.kind === 'group'),
    [pathologyGalleryLayoutUnits]
  );

  const pathologyAliases = useMemo(() => {
    if (!isPathologyPage) return [];
    return normalizeAliasesList(displayItem?.aliases, displayItem?.title || displayItem?.slug || '');
  }, [isPathologyPage, displayItem?.aliases, displayItem?.title, displayItem?.slug]);

  const pathologyFurtherLinks = useMemo(() => {
    if (!isPathologyPage) return [];
    return normalizeFurtherLinksList(displayItem?.furtherLinks);
  }, [isPathologyPage, displayItem?.furtherLinks]);

  const pathologyFurtherLinksMarkdown = useMemo(
    () => buildFurtherLinksMarkdown(pathologyFurtherLinks),
    [pathologyFurtherLinks]
  );

  const relatedCases = useMemo(() => {
    if (!isPathologyPage) return [];
    return Array.isArray(displayItem?.cases) ? displayItem.cases : [];
  }, [isPathologyPage, displayItem?.cases]);

  const visibleRelatedCases = useMemo(() => {
    if (!isPathologyPage) return [];
    const arr = Array.isArray(relatedCases) ? [...relatedCases] : [];
    arr.sort(compareBySlugNumberAsc);
    return arr;
  }, [isPathologyPage, relatedCases]);

  // ---------- breadcrumb / titres ----------
  const cdIndex = useMemo(() => safeGetSessionJson('cd-patho-index'), []);
  const indexPatho = cdIndex?.pathoIndex || {};
  const indexCase = cdIndex?.caseIndex || {};

  // Badges custom instantanés (ancienne relation Strapi), conservés pour les exceptions propres à une fiche.
  const instantBadges = useMemo(() => {
    if (!isPresentationNamespace) return [];

    const sources = [
      // Les données fraîchement revalidées doivent primer sur les index de navigation.
      parentPathology?.badges,
      displayItem?.badges,
      navCrumb?.pathology?.badges,
      indexPatho?.[pathologySlug]?.badges,
      indexCase?.[caseSlug]?.pathologyBadges,
      provisional?.badges,
    ];

    for (const source of sources) {
      const list = normalizeBadgesList(source);
      if (list.length) return list;
    }

    const singleSources = [
      pickPrimaryBadge(parentPathology?.badges),
      pickPrimaryBadge(displayItem?.badges),
      navCrumb?.pathology?.badge,
      indexPatho?.[pathologySlug]?.badge,
      indexCase?.[caseSlug]?.pathologyBadge,
    ];

    for (const source of singleSources) {
      const badge = ensureBadge(source);
      if (badge) return [badge];
    }

    return [];
  }, [
    isPresentationNamespace,
    navCrumb,
    indexPatho,
    indexCase,
    pathologySlug,
    caseSlug,
    parentPathology?.badges,
    displayItem?.badges,
    provisional?.badges,
  ]);

  const pathologyClassifications = useMemo(() => {
    if (!isPresentationNamespace) return [];
    const source = isPathologyPage ? displayItem?.classification : parentPathology?.classification;
    return normalizeClassifications(source);
  }, [
    isPresentationNamespace,
    isPathologyPage,
    displayItem?.classification,
    parentPathology?.classification,
  ]);

  const effectiveTaxonomy = embedded && props.taxonomy ? props.taxonomy : atlasTaxonomy;
  const taxonomyBadges = useMemo(
    () => resolveTaxonomyBadges(effectiveTaxonomy, pathologyClassifications),
    [effectiveTaxonomy, pathologyClassifications]
  );

  const pathologyBadges = useMemo(() => {
    if (!isPresentationNamespace) return [];
    // Ordre contractuel : généraux hérités de la taxonomie, puis custom de la fiche.
    return mergeBadgeLists(taxonomyBadges, instantBadges);
  }, [isPresentationNamespace, taxonomyBadges, instantBadges]);

  const pathologyBadge = useMemo(() => firstBadgeFromList(pathologyBadges), [pathologyBadges]);

  const displayTitle = useMemo(() => {
    if (isDocNamespace) return displayItem?.title || displayItem?.slug || 'Documentation';
    if (isPathologyPage) return displayItem?.title || displayItem?.slug || 'Pathologie';
    if (isPresentationNamespace && isCaseInPathology) return displayItem?.title || displayItem?.slug || 'Cas clinique';
    return displayItem?.title || displayItem?.slug || 'Cas clinique';
  }, [isDocNamespace, isPathologyPage, isPresentationNamespace, isCaseInPathology, displayItem?.title, displayItem?.slug]);



  const targetTitle = useMemo(() => {
    if (!expectedSlug) return null;

    if (isDocNamespace) {
      if (itemMatchesRoute && item?.title) return item.title;
      if (provisional?.title) return provisional.title;
      return expectedSlug;
    }

    if (isPathologyPage) {
      if (itemMatchesRoute && item?.title) return item.title;
      if (navCrumb?.pathology?.title) return navCrumb.pathology.title;
      if (indexPatho?.[pathologySlug]?.title) return indexPatho[pathologySlug].title;
      if (provisional?.title) return provisional.title;
      return pathologySlug || expectedSlug;
    }

    if (isCaseInPathology) {
      if (itemMatchesRoute && item?.title) return item.title;
      if (navCrumb?.case?.title) return navCrumb.case.title;
      if (indexCase?.[caseSlug]?.title) return indexCase[caseSlug].title;
      if (provisional?.title) return provisional.title;
      return caseSlug || expectedSlug;
    }

    if (navCrumb?.case?.title) return navCrumb.case.title;
    if (itemMatchesRoute && item?.title) return item.title;
    if (provisional?.title) return provisional.title;
    return caseSlug || expectedSlug;
  }, [
    expectedSlug,
    isDocNamespace,
    isPathologyPage,
    isCaseInPathology,
    navCrumb,
    indexPatho,
    indexCase,
    pathologySlug,
    caseSlug,
    itemMatchesRoute,
    item?.title,
    provisional?.title,
  ]);

  const instantPathologyTitle = useMemo(() => {
    if (!isPresentationNamespace) return null;

    if (parentPathology?.slug === pathologySlug && parentPathology?.title) return parentPathology.title;
    if (embedded) return displayItem?.title || provisional?.title || pathologySlug;
    if (navCrumb?.pathology?.title) return navCrumb.pathology.title;
    if (indexPatho?.[pathologySlug]?.title) return indexPatho[pathologySlug].title;
    return pathologySlug || 'Pathologie';
  }, [isPresentationNamespace, navCrumb, indexPatho, pathologySlug, parentPathology?.slug,
    parentPathology?.title, embedded, displayItem?.title, provisional?.title]);

  const docCrumb = useMemo(() => {
    if (!isDocNamespace) return null;

    const chain = [];
    let cur = itemMatchesRoute ? item : displayItem;
    for (let i = 0; i < 6; i += 1) {
      if (!cur) break;
      chain.push({ slug: cur.slug, title: cur.title || cur.slug, level: cur.level || '' });
      const p = cur?.parent?.data?.attributes || cur?.parent || null;
      cur = p || null;
    }
    const rev = [...chain].reverse();

    const subject =
      rev.find((x) => x.level === 'subject') ||
      (subjectSlug ? { slug: subjectSlug, title: subjectSlug, level: 'subject' } : null);

    const chapter =
      rev.find((x) => x.level === 'chapter') ||
      (chapterSlug ? { slug: chapterSlug, title: chapterSlug, level: 'chapter' } : null);

    const theItem =
      rev.find((x) => x.level === 'item') ||
      (docItemSlug ? { slug: docItemSlug, title: docItemSlug, level: 'item' } : null);

    const theSection =
      rev.find((x) => x.level === 'section') ||
      (docSectionSlug ? { slug: docSectionSlug, title: docSectionSlug, level: 'section' } : null);

    return { subject, chapter, theItem, theSection };
  }, [isDocNamespace, itemMatchesRoute, item, displayItem, subjectSlug, chapterSlug, docItemSlug, docSectionSlug]);

  const trainingHubTo = useMemo(() => {
    if (effectiveType === 'qa') return '/entrainement/qr';
    if (effectiveType === 'quiz') return '/entrainement/quiz';
    if (effectiveType === 'presentation') return '/entrainement/presentation';
    return '/entrainement';
  }, [effectiveType]);

  const breadcrumbItems = useMemo(() => {
    if (isDocNamespace) {
      const base = [
        { label: 'Accueil', to: '/' },
        { label: 'Documentation', to: '/documentation' },
      ];

      const isDefaultMedicineOral = isDefaultDocsChapter(subjectSlug, chapterSlug);

      if (docCrumb?.subject && !isDefaultMedicineOral) {
        base.push({
          label: docCrumb.subject.title,
          to: buildPath(docBasePath, [docCrumb.subject.slug]),
        });
      }

      if (docCrumb?.chapter && subjectSlug) {
        base.push({
          label: docCrumb.chapter.title,
          to: buildDocPublicPath(docBasePath, {
            subjectSlug,
            chapterSlug: docCrumb.chapter.slug,
          }),
        });
      }

      if (docCrumb?.theItem && subjectSlug && chapterSlug) {
        base.push({
          label: docCrumb.theItem.title,
          to: docSectionSlug
            ? buildDocPublicPath(docBasePath, {
                subjectSlug,
                chapterSlug,
                itemSlug: docCrumb.theItem.slug,
              })
            : null,
        });
      }

      if (docSectionSlug && docCrumb?.theSection) base.push({ label: docCrumb.theSection.title, to: null });

      return base;
    }

    // ✅ nouveaux hubs
    if (isPresentationNamespace) {
      const base = [
        { label: 'Accueil', to: '/' },
        { label: 'Atlas', to: '/atlas' },
      ];

      const pathoLabel = instantPathologyTitle || pathologySlug || 'Pathologie';
      const pathoTo = pathologySlug ? `/atlas/${pathologySlug}` : null;

      if (isPathologyPage) {
        base.push({ label: pathoLabel, to: null });
        return base;
      }

      base.push({ label: pathoLabel, to: pathoTo });
      base.push({ label: targetTitle || 'Cas clinique', to: null });
      return base;
    }

    // Cas d’entraînement autonome (Q/R, quiz ou présentation).
    const base = [
      { label: 'Accueil', to: '/' },
      { label: 'Entraînement', to: '/entrainement' },
    ];

    const crumbTypeLabel = typeLabelFromKey(effectiveType);
    if (
      crumbTypeLabel &&
      (effectiveType === 'qa' || effectiveType === 'quiz' || effectiveType === 'presentation')
    ) {
      base.push({ label: crumbTypeLabel, to: trainingHubTo });
    }

    base.push({ label: targetTitle || 'Cas clinique', to: null });
    return base;
  }, [
    isDocNamespace,
    docCrumb,
    docBasePath,
    subjectSlug,
    chapterSlug,
    docSectionSlug,

    isPresentationNamespace,
    isPathologyPage,
    pathologySlug,
    instantPathologyTitle,
    targetTitle,

    effectiveType,
    trainingHubTo,
  ]);

  // Lightbox + référence au contenu (le plan est géré par CaseDetailLayout)
  const [lightbox, setLightbox] = useState(null);
  const contentRef = useRef(null);
  const outlineRootRef = useRef(null);
  const markdownScopeKey = String(displayItem?.slug || displayItem?.id || expectedSlug || 'x');


  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;

    const onClick = (e) => {
      const t = e.target;
      if (!t) return;

      const citationLink = t.closest?.('a[href^="#cd-reference-"]');
      if (citationLink) {
        const match = String(citationLink.getAttribute('href') || '').match(/^#cd-reference-(\d+)$/);
        if (match) flashReferenceEntry(Number(match[1]));
        return;
      }

      if (t.tagName !== 'IMG') return;
      if (t.closest?.('[data-no-lightbox="1"]')) return;
      if (t.closest?.('.cd-child-card')) return;

      e.preventDefault();
      setLightbox({ src: t.dataset?.lightboxSrc || t.src, alt: t.alt || '' });
    };

    el.addEventListener('click', onClick);
    return () => el.removeEventListener('click', onClick);
  }, [
    displayItem?.content,
    qaList?.length,
    quizList?.length,
    pathologyGallery?.length,
    visibleRelatedCases?.length,
    docCurrentItemSections?.length,
  ]);

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e) => {
      if (e.key === 'Escape') setLightbox(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [lightbox]);

  const docChildSections = useMemo(() => {
    if (!isDocItemPage) return [];
    return Array.isArray(docCurrentItemSections) ? docCurrentItemSections : [];
  }, [isDocItemPage, docCurrentItemSections]);

  const docSectionsHeading = useMemo(() => {
    if (!isDocItemPage) return 'Sections';
    const value = typeof displayItem?.sectionsHeading === 'string' ? displayItem.sectionsHeading.trim() : '';
    return value || 'Sections';
  }, [isDocItemPage, displayItem?.sectionsHeading]);

  const docParentItem = useMemo(() => {
    if (!isDocNamespace || displayItem?.level !== 'section') return null;

    const parent = normalizeRelationEntity(displayItem?.parent);
    return parent?.level === 'item' ? parent : null;
  }, [isDocNamespace, displayItem]);

  const documentationScopeNodes = useMemo(() => {
    if (!isDocNamespace) return [];

    let itemNode = null;
    let sections = Array.isArray(docCurrentItemSections)
      ? [...docCurrentItemSections]
      : [];

    if (displayItem?.level === 'item') {
      itemNode = displayItem;
    } else if (displayItem?.level === 'section') {
      itemNode = docParentItem;

      // Le DocNode affiché est la version la plus complète / fraîche de la
      // section courante : il remplace la copie issue de la liste des sections.
      const currentSlug = String(displayItem?.slug || '').trim();
      let replaced = false;

      sections = sections.map((section) => {
        if (String(section?.slug || '').trim() !== currentSlug) return section;
        replaced = true;
        return displayItem;
      });

      if (currentSlug && !replaced) sections.push(displayItem);
    } else {
      // subject/chapter : hors logique de bibliographie commune d'un ITEM.
      return [displayItem].filter(Boolean);
    }

    sections = sortListSafe(
      sections.filter((section) => section?.level === 'section' && section?.slug)
    );

    const ordered = [itemNode, ...sections].filter(Boolean);
    const seenSlugs = new Set();

    return ordered.filter((node) => {
      const slug = String(node?.slug || '').trim();
      if (!slug) return true;
      if (seenSlugs.has(slug)) return false;
      seenSlugs.add(slug);
      return true;
    });
  }, [
    isDocNamespace,
    displayItem,
    docParentItem,
    docCurrentItemSections,
  ]);

  const creditsMarkdown = useMemo(() => {
    if (isDocNamespace && documentationScopeNodes.length) {
      return mergeCreditsMarkdown(...documentationScopeNodes);
    }

    if (isPathologyPage) {
      // V19 : un cas simplement associé à une pathologie n'est pas, en soi,
      // une source de la fiche.
      return getCreditsMarkdown(displayItem);
    }

    return getCreditsMarkdown(displayItem);
  }, [
    isDocNamespace,
    isPathologyPage,
    documentationScopeNodes,
    displayItem,
  ]);

  const pathologyNumberedCredits = useMemo(() => {
    if (!isPathologyPage) return null;
    return buildNumberedPathologyCredits(
      displayItem,
      visibleRelatedCases,
      pathologyGallery,
      displayItem?.content || ''
    );
  }, [isPathologyPage, displayItem, visibleRelatedCases, pathologyGallery]);

  /*
   * Fusion partielle des groupes d'images.
   *
   * Trois sous-zones sont évaluées séparément :
   * - la légende (caption) ;
   * - le crédit auteur ;
   * - la/les référence(s).
   *
   * Cela permet notamment de gérer le cas spécifique :
   * - mêmes images de groupe,
   * - même légende,
   * - même auteur,
   * - mais plusieurs références bibliographiques distinctes.
   *
   * Exemple de rendu voulu : "Gzzz [2] [3]".
   */
  const pathologyGallerySharedSources = useMemo(() => {
    const byStartIndex = new Map();
    const startIndexByMember = new Map();

    const describeSource = (galleryItem) => {
      const visibleSourceUrl = gallerySourceUrlWithoutGroupMetadata(galleryItem?.sourceUrl);
      if (!visibleSourceUrl) return null;

      const marker = parseGalleryReferenceMarker(galleryItem?.sourceUrl);
      const isBibliographicMarker = isBibliographicGalleryMarker(marker);
      const credit = String(galleryItem?.credit || '').trim();

      if (isBibliographicMarker) {
        const referenceNumber = galleryReferenceNumber(galleryItem, pathologyNumberedCredits);
        if (!credit && !referenceNumber) return null;

        return {
          signature: JSON.stringify([
            'bibliographic',
            visibleSourceUrl,
            credit,
            referenceNumber || null,
          ]),
          model: {
            kind: 'bibliographic',
            credit,
            referenceNumber,
            visibleSourceUrl,
          },
        };
      }

      const sourceLabel = gallerySourceLabelFromUrl(visibleSourceUrl, visibleRelatedCases);
      const internalSourcePath = galleryInternalSourcePath(visibleSourceUrl);

      return {
        signature: JSON.stringify([
          'legacy',
          visibleSourceUrl,
          credit,
          sourceLabel,
          internalSourcePath,
        ]),
        model: {
          kind: 'legacy',
          credit,
          sourceUrl: visibleSourceUrl,
          sourceLabel,
          internalSourcePath,
        },
      };
    };

    (Array.isArray(pathologyGalleryGroupRuns) ? pathologyGalleryGroupRuns : []).forEach((run) => {
      const members = pathologyGallery.slice(run.startIndex, run.endIndex + 1);
      if (members.length < 2) return;

      const captionModels = members.map((item) => ({
        title: String(item?.title || '').trim(),
        caption: String(item?.caption || '').trim(),
      }));
      const firstCaption = captionModels[0];
      const hasAnyCaptionCopy = captionModels.some((item) => Boolean(item.title || item.caption));
      const hasAllCaptionCopy = captionModels.every((item) => Boolean(item.title || item.caption));
      const hasSharedCaption = Boolean(
        hasAllCaptionCopy &&
        firstCaption &&
        captionModels.every(
          (item) => item.title === firstCaption.title && item.caption === firstCaption.caption
        )
      );
      const hasSharedCaptionColumns = Boolean(hasAllCaptionCopy && !hasSharedCaption);

      const descriptors = members.map(describeSource);
      const exactFirst = descriptors[0];
      const hasExactSharedSource = Boolean(
        exactFirst && descriptors.every((descriptor) => descriptor && descriptor.signature === exactFirst.signature)
      );

      let sharedSourceModel = null;

      if (hasExactSharedSource) {
        if (exactFirst.model.kind === 'bibliographic') {
          const referenceNumbers = [];
          const seenNumbers = new Set();
          descriptors.forEach((descriptor) => {
            const value = Number(descriptor?.model?.referenceNumber) || 0;
            if (!value || seenNumbers.has(value)) return;
            seenNumbers.add(value);
            referenceNumbers.push(value);
          });

          sharedSourceModel = {
            kind: 'bibliographic',
            credit: exactFirst.model.credit,
            referenceNumbers,
          };
        } else {
          sharedSourceModel = { ...exactFirst.model };
        }
      } else {
        const allBibliographic = descriptors.every((descriptor) => descriptor?.model?.kind === 'bibliographic');

        if (allBibliographic) {
          const normalizedCredit = String(descriptors[0]?.model?.credit || '').trim().toLocaleLowerCase('fr');
          const sameCredit = descriptors.every(
            (descriptor) => String(descriptor?.model?.credit || '').trim().toLocaleLowerCase('fr') === normalizedCredit
          );

          if (sameCredit) {
            const displayCredit = String(descriptors[0]?.model?.credit || '').trim();
            const referenceNumbers = [];
            const seenNumbers = new Set();

            descriptors.forEach((descriptor) => {
              const value = Number(descriptor?.model?.referenceNumber) || 0;
              if (!value || seenNumbers.has(value)) return;
              seenNumbers.add(value);
              referenceNumbers.push(value);
            });

            if (displayCredit || referenceNumbers.length) {
              sharedSourceModel = {
                kind: 'bibliographic',
                credit: displayCredit,
                referenceNumbers,
              };
            }
          }
        }
      }

      if (!sharedSourceModel) return;

      const shared = {
        ...run,
        ...sharedSourceModel,
        // Permet au rendu de distinguer :
        // - source seule : une seule séparation image -> zone grise ;
        // - légende + source : une seconde séparation légende -> auteur/source.
        hasCaptionCopy: hasAnyCaptionCopy,
        // Si toutes les cartes du run affichent exactement la même légende,
        // celle-ci est rendue une seule fois sur toute la largeur du groupe.
        sharedCaption: hasSharedCaption ? firstCaption : null,
        // Si toutes les cartes possèdent une légende mais que celles-ci diffèrent,
        // React construit une seule bande commune divisée en colonnes de même largeur.
        // Une carte sans légende conserve le rendu individuel afin de ne jamais
        // fabriquer artificiellement une colonne vide.
        captionColumns: hasSharedCaptionColumns ? captionModels : null,
      };
      byStartIndex.set(run.startIndex, shared);

      for (let index = run.startIndex; index <= run.endIndex; index += 1) {
        startIndexByMember.set(index, run.startIndex);
      }
    });

    return { byStartIndex, startIndexByMember };
  }, [
    pathologyGallery,
    pathologyGalleryGroupRuns,
    pathologyNumberedCredits,
    visibleRelatedCases,
  ]);

  const documentationNumberedCredits = useMemo(() => {
    if (!isDocNamespace) return null;
    return buildNumberedDocumentationCredits(documentationScopeNodes);
  }, [isDocNamespace, documentationScopeNodes]);

  const usesGalleryReferenceSystem = useMemo(() => {
    if (!isPathologyPage) return false;
    return pathologyGallery.some((galleryItem) =>
      isBibliographicGalleryMarker(parseGalleryReferenceMarker(galleryItem?.sourceUrl))
    );
  }, [isPathologyPage, pathologyGallery]);

  const usesInlineCitationSystem = useMemo(() => {
    if (!isPathologyPage) return false;
    // Inclut les citations textuelles [@citekey] ET les images enrichies
    // data-odonto-cite afin d'activer le système de références Atlas dans
    // les deux cas.
    return extractOrderedContentReferenceKeys(displayItem?.content || '').length > 0;
  }, [isPathologyPage, displayItem?.content]);

  const usesPathologyReferenceSystem = usesGalleryReferenceSystem || usesInlineCitationSystem;

  const usesDocumentationReferenceSystem = useMemo(() => {
    if (!isDocNamespace) return false;
    return documentationScopeNodes.some(
      (node) => extractOrderedContentReferenceKeys(node?.content || '').length > 0
    );
  }, [isDocNamespace, documentationScopeNodes]);

  const renderedDisplayContent = useMemo(() => {
    const raw = displayItem?.content || '';

    if (isPathologyPage && usesInlineCitationSystem) {
      return renderInlineContentCitations(raw, pathologyNumberedCredits);
    }

    if (isDocNamespace && usesDocumentationReferenceSystem) {
      return renderInlineContentCitations(raw, documentationNumberedCredits);
    }

    return raw;
  }, [
    isPathologyPage,
    isDocNamespace,
    usesInlineCitationSystem,
    usesDocumentationReferenceSystem,
    displayItem?.content,
    pathologyNumberedCredits,
    documentationNumberedCredits,
  ]);

  const renderPathologyGalleryFigure = (galleryItem, index, { groupStartIndex = null } = {}) => {
    const captionId = `cd-gallery-caption-${markdownScopeKey}-${index}`;
    const referenceMarker = parseGalleryReferenceMarker(galleryItem.sourceUrl);
    const isBibliographicMarker = isBibliographicGalleryMarker(referenceMarker);
    const referenceNumber = galleryReferenceNumber(galleryItem, pathologyNumberedCredits);
    const sharedSourceModel = Number.isInteger(groupStartIndex)
      ? pathologyGallerySharedSources.byStartIndex.get(groupStartIndex) || null
      : null;
    const belongsToSharedSource = Boolean(sharedSourceModel);
    const belongsToSharedCaption = Boolean(sharedSourceModel?.sharedCaption);
    const belongsToSharedCaptionColumns = Boolean(sharedSourceModel?.captionColumns);
    const belongsToSharedCaptionArea = belongsToSharedCaption || belongsToSharedCaptionColumns;
    const sharedCaptionId = belongsToSharedCaption
      ? `cd-gallery-shared-caption-${markdownScopeKey}-${groupStartIndex}`
      : '';
    const sharedCaptionColumnId = belongsToSharedCaptionColumns
      ? `cd-gallery-shared-caption-${markdownScopeKey}-${groupStartIndex}-${index}`
      : '';
    const sharedSourceContentId = belongsToSharedSource
      ? `cd-gallery-shared-source-content-${markdownScopeKey}-${groupStartIndex}`
      : '';
    const visibleSourceUrl = gallerySourceUrlWithoutGroupMetadata(galleryItem.sourceUrl);
    const sourceLabel = isBibliographicMarker
      ? ''
      : gallerySourceLabelFromUrl(visibleSourceUrl, visibleRelatedCases);
    const internalSourcePath = isBibliographicMarker
      ? ''
      : galleryInternalSourcePath(visibleSourceUrl);
    const hasBibliographicFooter = Boolean(
      isBibliographicMarker && (galleryItem.credit || referenceNumber)
    );
    const hasLegacySource = Boolean(!isBibliographicMarker && visibleSourceUrl);
    const hasCaptionCopy = Boolean(galleryItem.title || galleryItem.caption);
    const hasSourceFooter = Boolean(hasBibliographicFooter || hasLegacySource);
    const renderCaptionCopy = Boolean(hasCaptionCopy && !belongsToSharedCaptionArea);
    const renderSourceFooter = Boolean(hasSourceFooter && !belongsToSharedSource);
    const hasIndividualCaption = renderCaptionCopy || renderSourceFooter;
    const describedBy = [
      hasIndividualCaption ? captionId : '',
      sharedCaptionId,
      sharedCaptionColumnId,
      sharedSourceContentId,
    ]
      .filter(Boolean)
      .join(' ') || undefined;

    return (
      <figure className={`cd-gallery-item${belongsToSharedCaptionArea ? ' has-shared-caption-area' : ''}`}>
        <button
          type="button"
          className="cd-gallery-image-button"
          onClick={() =>
            setLightbox({
              src: galleryItem.fullImageUrl || galleryItem.imageUrl,
              alt: galleryItem.alt || '',
            })
          }
          aria-label={`Agrandir ${galleryItem.alt || `l’image ${index + 1}`}`}
          aria-describedby={describedBy}
        >
          <img
            className="cd-gallery-image"
            src={galleryItem.imageUrl}
            alt={galleryItem.alt || ''}
            loading="lazy"
            data-no-lightbox="1"
            data-gallery-width={galleryItem.image?.width || ''}
            data-gallery-height={galleryItem.image?.height || ''}
          />
        </button>

        {hasIndividualCaption && (
          <figcaption
            id={captionId}
            className={`cd-gallery-caption${renderCaptionCopy ? ' has-caption-copy' : ''}${renderSourceFooter ? ' has-source-footer' : ''}`}
          >
            {renderCaptionCopy && (
              <div className="cd-gallery-caption-copy">
                {galleryItem.title && <strong className="cd-gallery-title">{galleryItem.title}</strong>}
                {galleryItem.caption && <span>{galleryItem.caption}</span>}
              </div>
            )}

            {hasBibliographicFooter && renderSourceFooter && (
              <small className="cd-gallery-source-row cd-gallery-credit cd-gallery-credit-compact">
                {renderCaptionCopy && <span className="cd-gallery-source-rule" aria-hidden="true" />}
                <span className="cd-gallery-credit-inline">
                  {galleryItem.credit && <span>{galleryItem.credit}</span>}
                  {referenceNumber && (
                    <a
                      className="cd-gallery-reference-link"
                      href={`#cd-reference-${referenceNumber}`}
                      aria-label={`Voir la source ${referenceNumber}`}
                      onClick={() => flashReferenceEntry(referenceNumber)}
                    >
                      [{referenceNumber}]
                    </a>
                  )}
                </span>
              </small>
            )}

            {hasLegacySource && renderSourceFooter && (
              <small className="cd-gallery-source-row cd-gallery-credit cd-gallery-credit-legacy">
                {renderCaptionCopy && <span className="cd-gallery-source-rule" aria-hidden="true" />}
                {galleryItem.credit && (
                  <span className="cd-gallery-meta-row">
                    <span className="cd-gallery-meta-label">Crédit :</span>{' '}
                    <span>{galleryItem.credit}</span>
                  </span>
                )}
                <span className="cd-gallery-meta-row">
                  <span className="cd-gallery-meta-label">Source :</span>{' '}
                  {internalSourcePath ? (
                    <Link to={internalSourcePath}>{sourceLabel || 'Cas clinique'}</Link>
                  ) : (
                    <a href={visibleSourceUrl} target="_blank" rel="noreferrer">
                      {sourceLabel || 'Source'}
                    </a>
                  )}
                </span>
              </small>
            )}
          </figcaption>
        )}
      </figure>
    );
  };

  const renderPathologyGallerySharedBand = (sharedSource, startIndex) => {
    if (!sharedSource) return null;

    return (
      <div
        id={`cd-gallery-shared-source-${markdownScopeKey}-${startIndex}`}
        className={`cd-gallery-shared-source${sharedSource.sharedCaption ? ' has-shared-caption' : sharedSource.captionColumns ? ' has-shared-caption-columns' : sharedSource.hasCaptionCopy ? ' has-caption-copy' : ' is-source-only'}`}
      >
        {sharedSource.sharedCaption && (
          <div
            id={`cd-gallery-shared-caption-${markdownScopeKey}-${startIndex}`}
            className="cd-gallery-shared-caption-copy"
          >
            {sharedSource.sharedCaption.title && (
              <strong className="cd-gallery-title">{sharedSource.sharedCaption.title}</strong>
            )}
            {sharedSource.sharedCaption.caption && <span>{sharedSource.sharedCaption.caption}</span>}
          </div>
        )}

        {sharedSource.captionColumns && (
          <div
            className="cd-gallery-shared-caption-columns"
            style={{ '--cd-gallery-caption-columns': sharedSource.captionColumns.length }}
          >
            {sharedSource.captionColumns.map((captionModel, columnIndex) => {
              const memberIndex = startIndex + columnIndex;
              return (
                <div
                  key={`${memberIndex}-${captionModel.title}-${captionModel.caption}`}
                  id={`cd-gallery-shared-caption-${markdownScopeKey}-${startIndex}-${memberIndex}`}
                  className="cd-gallery-shared-caption-column"
                >
                  {captionModel.title && (
                    <strong className="cd-gallery-title">{captionModel.title}</strong>
                  )}
                  {captionModel.caption && <span>{captionModel.caption}</span>}
                </div>
              );
            })}
          </div>
        )}

        {sharedSource.kind === 'bibliographic' ? (
          <small
            id={`cd-gallery-shared-source-content-${markdownScopeKey}-${startIndex}`}
            className="cd-gallery-credit cd-gallery-credit-compact cd-gallery-shared-source-content"
          >
            {(sharedSource.sharedCaption || sharedSource.captionColumns) && (
              <span className="cd-gallery-source-rule" aria-hidden="true" />
            )}
            <span className="cd-gallery-credit-inline">
              {sharedSource.credit && <span>{sharedSource.credit}</span>}
              {(Array.isArray(sharedSource.referenceNumbers)
                ? sharedSource.referenceNumbers
                : sharedSource.referenceNumber
                  ? [sharedSource.referenceNumber]
                  : []
              ).map((referenceNumber, refIndex) => (
                <a
                  key={`${referenceNumber}-${refIndex}`}
                  className="cd-gallery-reference-link"
                  href={`#cd-reference-${referenceNumber}`}
                  aria-label={`Voir la source ${referenceNumber}`}
                  onClick={() => flashReferenceEntry(referenceNumber)}
                  style={!sharedSource.credit && refIndex === 0 ? { marginLeft: 0 } : undefined}
                >
                  [{referenceNumber}]
                </a>
              ))}
            </span>
          </small>
        ) : (
          <small
            id={`cd-gallery-shared-source-content-${markdownScopeKey}-${startIndex}`}
            className="cd-gallery-credit cd-gallery-credit-legacy cd-gallery-shared-source-content"
          >
            {(sharedSource.sharedCaption || sharedSource.captionColumns) && (
              <span className="cd-gallery-source-rule" aria-hidden="true" />
            )}
            {sharedSource.credit && (
              <span className="cd-gallery-meta-row">
                <span className="cd-gallery-meta-label">Crédit :</span>{' '}
                <span>{sharedSource.credit}</span>
              </span>
            )}
            <span className="cd-gallery-meta-row">
              <span className="cd-gallery-meta-label">Source :</span>{' '}
              {sharedSource.internalSourcePath ? (
                <Link to={sharedSource.internalSourcePath}>
                  {sharedSource.sourceLabel || 'Cas clinique'}
                </Link>
              ) : (
                <a href={sharedSource.sourceUrl} target="_blank" rel="noreferrer">
                  {sharedSource.sourceLabel || 'Source'}
                </a>
              )}
            </span>
          </small>
        )}
      </div>
    );
  };

  const showExtras = Boolean(
    creditsMarkdown ||
    (usesPathologyReferenceSystem && pathologyNumberedCredits?.entries?.length) ||
    (usesDocumentationReferenceSystem && documentationNumberedCredits?.entries?.length)
  );

  // Un seul arbre de contenu, autonome ou inséré dans une catégorie Atlas.
  const article = (
    <article className={`casedetail${embedded ? ' atlas-explorer-general-article' : ''}`} ref={contentRef}>
      {!embedded && (
        <div className="cd-page-header">
          <Breadcrumbs items={breadcrumbItems} />
        </div>
      )}

      <div className="cd-article-inner">
        <div className="cd-content" ref={outlineRootRef}>
          <div className="cd-entry-top">
            <div className="cd-entry-heading-copy">
              <div className="cd-entry-hero-copy">
                <PageTitle description={displayItem?.excerpt || (embedded ? provisional?.excerpt : '') || ''}>
                  {embedded ? props.categoryTitle : displayTitle}
                </PageTitle>
                {embedded && props.titleAccessory}

                {isPathologyPage && pathologyBadges.length > 0 && (
                  <div className="cd-type-badge">
                    <div className="cd-type-badges" aria-label="Badges de pathologie">
                      {pathologyBadges.map((badge, index) => (
                        <span
                          key={`${badge.variant || 'info'}:${badge.text}:${index}`}
                          className={`badge badge-soft-outline badge-${badge.variant || 'info'}`}
                        >
                          {badge.text}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {isPathologyPage && pathologyAliases.length > 0 && (
                  <div className="cd-aliases" aria-label="Autres appellations de la pathologie">
                    <span className="cd-aliases-label">
                      {pathologyAliases.length > 1 ? 'Autres appellations :' : 'Autre appellation :'}
                    </span>
                    <span className="cd-aliases-list">
                      {pathologyAliases.map((alias) => (
                        <span key={alias} className="cd-alias">{alias}</span>
                      ))}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>

        {error && (
          <div className="cd-state error" role={embedded ? 'alert' : undefined}>
            {error}
            {embedded && (
              <button type="button" className="atlas-explorer-general-retry"
                onClick={() => setRefreshToken((value) => value + 1)}>
                Réessayer
              </button>
            )}
          </div>
        )}

        <div className="cd-entry-hero">
          <div className="cd-entry-body">
            {displayItem?.content ? (
              <CaseMarkdown
                scopeKey={markdownScopeKey}
                referenceNumbers={
                  isDocNamespace
                    ? documentationNumberedCredits?.citationNumbers
                    : isPathologyPage
                      ? pathologyNumberedCredits?.citationNumbers
                      : null
                }
              >
                {renderedDisplayContent}
              </CaseMarkdown>
            ) : (
              !error && (embedded ? loading : !displayItem) && (
                <div className="cd-state" role="status">Chargement…</div>
              )
            )}
          </div>
        </div>
      </div>

      {/* Dans l'Atlas : la classification pédagogique suit le cours,
          à la largeur du catalogue, avant la galerie et les crédits. */}
      {embedded && props.afterCourse}

      {/* DOC children */}
      {isDocNamespace && displayMatchesRoute && isDocItemPage && docChildSections.length > 0 && (
        <section className="cd-children cd-doc-sections" aria-labelledby="cd-doc-sections-title">
          <div className="cd-doc-sections-heading">
            <h2 id="cd-doc-sections-title" className="cd-children-title">
              {docSectionsHeading}
            </h2>
          </div>

          <ol className="cd-children-grid cd-doc-sections-grid">
            {docChildSections.map((s, index) => {
              const to = buildDocPublicPath(docBasePath, {
                subjectSlug,
                chapterSlug,
                itemSlug: docItemSlug,
                sectionSlug: s.slug,
              });
              const sectionNumber = String(index + 1).padStart(2, '0');
              return (
                <li key={s.slug} className="cd-doc-section-item">
                  <Link
                    to={to}
                    className="cd-child-card ui-card cd-doc-section-card"
                    state={{ prefetch: { slug: s.slug, title: s.title || s.slug, type: 'doc' } }}
                    aria-label={`Section ${index + 1} : ${s.title || s.slug}`}
                  >
                    <div className="cd-doc-section-card-top" aria-hidden="true">
                      <span className="cd-doc-section-number">{sectionNumber}</span>

                      <span className="cd-doc-section-visual">
                        {s.coverUrl ? (
                          <img
                            className="cd-doc-section-cover"
                            src={s.coverUrl}
                            alt=""
                            loading="lazy"
                            data-no-lightbox="1"
                          />
                        ) : (
                          <svg className="cd-doc-section-icon" viewBox="0 0 24 24">
                            <path d="M7 3.75h7.35L18 7.4v12.85H7V3.75Z" />
                            <path d="M14 3.75V7.8h4" />
                            <path d="M9.75 11h5.5M9.75 14h5.5M9.75 17h3.4" />
                          </svg>
                        )}
                      </span>
                    </div>

                    <div className="cd-doc-section-content">
                      <div className="cd-child-title cd-doc-section-title">{s.title || s.slug}</div>
                      {s.excerpt && <div className="cd-child-excerpt cd-doc-section-excerpt">{s.excerpt}</div>}
                    </div>

                    <span className="cd-doc-section-arrow" aria-hidden="true">
                      <svg viewBox="0 0 24 24">
                        <path d="M5 12h13M13 7l5 5-5 5" />
                      </svg>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {/* PATHO gallery */}
      {!isDocNamespace && isPathologyPage && displayMatchesRoute && pathologyGallery.length > 0 && (
        <section className="cd-pathology-gallery" aria-labelledby="cd-pathology-gallery-title">
          <h2 id="cd-pathology-gallery-title" className="cd-children-title">
            Galerie
          </h2>

          <div ref={pathologyGalleryRowsRef} className="cd-pathology-gallery-grid">
            {pathologyGalleryLayoutRows.map((row, rowIndex) => {
              const rowKey = row.units.map((unit) => unit.startIndex).join('-') || rowIndex;

              return (
                <div
                  key={`gallery-row-${rowKey}`}
                  className="cd-pathology-gallery-row"
                  data-gallery-row={rowIndex}
                  data-gallery-row-columns={row.usedColumns}
                >
                  {row.units.map((unit) => {
                    const unitItems = pathologyGallery.slice(unit.startIndex, unit.endIndex + 1);
                    const unitSpan = unit.span || galleryLayoutUnitSpan(unit);
                    const unitStyle = { '--cd-gallery-unit-span': unitSpan };

                    if (unit.kind === 'single') {
                      const galleryItem = unitItems[0];
                      const itemKey = galleryItem?.id ?? `${galleryItem?.imageUrl}-${unit.startIndex}`;

                      return (
                        <div
                          key={itemKey}
                          className="cd-gallery-unit cd-gallery-unit-single cd-gallery-item-wrap is-size-1"
                          data-gallery-index={unit.startIndex}
                          style={unitStyle}
                        >
                          {renderPathologyGalleryFigure(galleryItem, unit.startIndex)}
                        </div>
                      );
                    }

                    const sharedSource = pathologyGallerySharedSources.byStartIndex.get(unit.startIndex) || null;
                    const groupKey = `gallery-group-${unit.identity}-${unit.startIndex}`;

                    return (
                      <div
                        key={groupKey}
                        className={`cd-gallery-unit cd-gallery-unit-group is-size-${unitSpan}${sharedSource ? ' has-shared-band' : ''}`}
                        data-gallery-group-size={unit.count}
                        style={{
                          ...unitStyle,
                          '--cd-gallery-group-size': unit.count,
                        }}
                      >
                        <div className="cd-gallery-group-grid">
                          {unitItems.map((galleryItem, offset) => {
                            const index = unit.startIndex + offset;
                            const itemKey = galleryItem.id ?? `${galleryItem.imageUrl}-${index}`;

                            return (
                              <div
                                key={itemKey}
                                className="cd-gallery-group-cell"
                                data-gallery-index={index}
                              >
                                {renderPathologyGalleryFigure(galleryItem, index, {
                                  groupStartIndex: unit.startIndex,
                                })}
                              </div>
                            );
                          })}
                        </div>

                        {renderPathologyGallerySharedBand(sharedSource, unit.startIndex)}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Cas cliniques associés à la pathologie Atlas */}
      {!isDocNamespace && isPathologyPage && displayMatchesRoute && relatedCases.length > 0 && (
        <section className="cd-children cd-related" aria-labelledby="cd-related-cases-title">
          <div className="cd-related-head">
            <h2 id="cd-related-cases-title" className="cd-children-title">
              Cas cliniques associés
            </h2>
          </div>

          <ul className="cd-associated-cases-list">
            {visibleRelatedCases.map((c) => (
              <li key={c.slug} className="cd-associated-case-item">
                <Link
                  to={`/atlas/${pathologySlug}/${c.slug}`}
                  state={{
                    breadcrumb: {
                      mode: 'atlas',
                      pathology: {
                        slug: pathologySlug,
                        title: instantPathologyTitle || pathologySlug,
                        badge: pathologyBadge, // ✅ compat : premier badge
                        badges: pathologyBadges, // ✅ liste complète pour l'entête
                      },
                      case: { slug: c.slug, title: c.title || c.slug },
                    },
                    prefetch: { slug: c.slug, title: c.title || c.slug, type: c.type || 'presentation' },
                  }}
                  className="cd-associated-case-link"
                  onMouseEnter={() => prefetchCase(c.slug, { publicationState: PUB_STATE }).catch(() => {})}
                  onFocus={() => prefetchCase(c.slug, { publicationState: PUB_STATE }).catch(() => {})}
                  onPointerDown={() => prefetchCase(c.slug, { publicationState: PUB_STATE }).catch(() => {})}
                >
                  <span className="cd-associated-case-icon" aria-hidden="true">
                    <AssociatedCaseIcon />
                  </span>
                  <span className="cd-associated-case-title">{c.title || c.slug}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* QA */}
      {!isDocNamespace && displayMatchesRoute && qaList.length > 0 && (
        <section className="qa-section">
          <h2 className="qa-title">{isPathologyPage ? 'Questions (pathologie)' : 'Questions'}</h2>

          {qaList.map((qa, i) => {
            const qTxt = qa?.question || `Question ${i + 1}`;
            const ans = qa?.answer || '';
            return (
              <details key={qa?.id ?? `${markdownScopeKey}-qa-${i}`} className="qa-item">
                <summary className="qa-q">
                  <span className="qa-num">{i + 1}.</span>
                  <span className="qa-text">{qTxt}</span>
                </summary>

                <div className="qa-a">
                  <CaseMarkdown>{ans}</CaseMarkdown>
                </div>
              </details>
            );
          })}
        </section>
      )}

      {/* QUIZ */}
      {!isDocNamespace && displayMatchesRoute && quizList.length > 0 && (
        <section className="quiz-section">
          <h2 className="quiz-title">{isPathologyPage ? 'Quiz (pathologie)' : 'Quiz'}</h2>

          {quizList.map((qb, i) => (
            <QuizBlock
              key={qb?.id ?? `${markdownScopeKey}-quiz-${i}`}
              block={qb}
              index={i}
              total={quizList.length}
              seedKey={`${markdownScopeKey}-${qb?.id ?? i}`}
              Markdown={CaseMarkdown}
            />
          ))}
        </section>
      )}

      {/* PATHO : liens complémentaires, tout à la fin du contenu principal */}
      {!isDocNamespace &&
        isPathologyPage &&
        displayMatchesRoute &&
        pathologyFurtherLinksMarkdown && (
          <section className="cd-further-links" aria-label="Pour aller plus loin">
            <CaseMarkdown scopeKey={`${markdownScopeKey}-further-links`}>
              {pathologyFurtherLinksMarkdown}
            </CaseMarkdown>
          </section>
        )}

      </div>

      {/* EXTRAS — hors du conteneur principal asymétrique */}
      {displayMatchesRoute && showExtras && (
        <section className="cd-extras">
          <div className="cd-references cd-credits">
            <h3>Sources et crédits</h3>
            {isPathologyPage && usesPathologyReferenceSystem && pathologyNumberedCredits?.entries?.length ? (
              <NumberedCreditsList model={pathologyNumberedCredits} Markdown={CaseMarkdown} />
            ) : isDocNamespace && usesDocumentationReferenceSystem && documentationNumberedCredits?.entries?.length ? (
              <NumberedCreditsList model={documentationNumberedCredits} Markdown={CaseMarkdown} />
            ) : (
              <CaseMarkdown>{creditsMarkdown}</CaseMarkdown>
            )}
          </div>
        </section>
      )}
    </article>
  );

  const lightboxView = lightbox && (
        <div
          className="lb-backdrop"
          onClick={() => setLightbox(null)}
          role="button"
          tabIndex={0}
          aria-label="Fermer l’aperçu"
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') setLightbox(null);
          }}
        >
          <img className="lb-img" src={lightbox.src} alt={lightbox.alt} />
        </div>
      );

  if (embedded) {
    return <>{article}{lightboxView}</>;
  }

  return (
    <CaseDetailLayout
      caseSlug={caseSlug}
      pathologySlug={pathologySlug}
      docItemSlug={docItemSlug}
      docSectionSlug={docSectionSlug}
      outlineRootRef={outlineRootRef}
      markdownScopeKey={markdownScopeKey}
      lightbox={lightboxView}
      asideProps={{
        mode: isDocNamespace ? 'docs' : isPresentationNamespace ? 'presentation' : 'cases',
        currentType: isPresentationNamespace || isDocNamespace ? null : effectiveType,
        currentCaseSlug: isPresentationNamespace ? (isCaseInPathology ? caseSlug : null) : isPlainCase ? caseSlug : null,
        currentPathologySlug: isPresentationNamespace ? pathologySlug : null,
        prefetchRelated: location.state?.relatedPrefetch || null,
        docBasePath,
        docSubjectSlug: subjectSlug,
        docChapterSlug: chapterSlug,
        docItemSlug,
        docSectionSlug,
        currentDocSections: docCurrentItemSections,
        setCurrentDocSections: setDocCurrentItemSections,
        pubState: PUB_STATE,
        refreshToken,
      }}
    >
      {article}
    </CaseDetailLayout>
  );
}

/*
 * La navigation est propre à une page autonome. La fiche intégrée n'instancie
 * ni ce shell, ni le plan, ni le contexte du drawer (aucun scroll lock).
 */
function CaseDetailLayout({
  caseSlug, pathologySlug, docItemSlug, docSectionSlug,
  outlineRootRef, markdownScopeKey, asideProps, children, lightbox,
}) {
  const isNarrow = useIsNarrow(980);
  const { mobileOpen, setMobileOpen } = useCaseDetailSidebar();
  const [drawerView, setDrawerView] = useState('cases');
  const [collapsedDesktop, setCollapsedDesktop] = useState(() => {
    try {
      return localStorage.getItem(LS_KEY_COLLAPSE) === '1';
    } catch {
      return false;
    }
  });

  const [collapseDone, setCollapseDone] = useState(() => collapsedDesktop && !isNarrow);

  useEffect(() => {
    if (isNarrow) setMobileOpen(false);
  }, [caseSlug, pathologySlug, docItemSlug, docSectionSlug, isNarrow, setMobileOpen]);

  useEffect(() => {
    if (isNarrow && mobileOpen) setDrawerView('cases');
  }, [isNarrow, mobileOpen]);

  useEffect(
    () => () => {
      setMobileOpen(false);
    },
    [setMobileOpen]
  );

  // lock body scroll on mobile drawer
  useEffect(() => {
    if (!isNarrow) return;

    const prevOverflow = document.body.style.overflow;
    const prevOverscroll = document.body.style.overscrollBehavior;

    if (mobileOpen) {
      document.body.style.overflow = 'hidden';
      document.body.style.overscrollBehavior = 'contain';
    } else {
      document.body.style.overflow = prevOverflow || '';
      document.body.style.overscrollBehavior = prevOverscroll || '';
    }

    const onKeyDown = (e) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };

    if (mobileOpen) document.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow || '';
      document.body.style.overscrollBehavior = prevOverscroll || '';
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [mobileOpen, isNarrow, setMobileOpen]);

  const collapsed = isNarrow ? !mobileOpen : collapsedDesktop;

  useEffect(() => {
    if (isNarrow) return;
    setCollapseDone(false);
  }, [collapsedDesktop, isNarrow]);

  useEffect(() => {
    if (isNarrow) return;
    if (collapsedDesktop) setCollapseDone(true);
  }, [isNarrow]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleSidebar = () => {
    if (isNarrow) {
      setMobileOpen((v) => !v);
      return;
    }
    setCollapsedDesktop((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(LS_KEY_COLLAPSE, next ? '1' : '0');
      } catch {}
      return next;
    });
  };

  const {
    items: outlineItems,
    activeId: activeOutlineId,
    scrollToHeading: scrollToOutlineHeading,
  } = useCaseDetailOutline(outlineRootRef, markdownScopeKey);
  const drawerOpen = isNarrow && mobileOpen;

  return (
    <div className={['cd-shell', collapsed ? 'is-collapsed' : '', drawerOpen ? 'is-drawer-open' : ''].join(' ')}>
      <Aside
        {...asideProps}
        collapsed={collapsed}
        collapseDone={collapseDone}
        setCollapseDone={setCollapseDone}
        onToggle={toggleSidebar}
        isNarrow={isNarrow}
        drawerView={drawerView}
        setDrawerView={setDrawerView}
        closeMobile={() => setMobileOpen(false)}
        outlineItems={outlineItems}
        activeOutlineId={activeOutlineId}
        onOutlineNavigate={scrollToOutlineHeading}
      />
      {drawerOpen && (
        <div
          className="cd-drawer-scrim"
          role="button"
          tabIndex={0}
          aria-label="Fermer le menu"
          onClick={() => setMobileOpen(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') setMobileOpen(false);
          }}
        />
      )}
      <main className="cd-main" aria-hidden={drawerOpen}>
        {children}
      </main>
      {lightbox}
    </div>
  );
}

// Point d'entrée explicite pour l'Atlas. La requête détaillée, le cache
// et le rendu Markdown, galerie et bibliographie sont ceux de CaseDetail.
export function AtlasCategoryArticle({ item, title, taxonomy, titleAccessory, children }) {
  return (
    <CaseDetail
      key={item.slug}
      kind="cas-presentation"
      pathologySlug={item.slug}
      embedded
      generalItem={item}
      categoryTitle={title}
      taxonomy={taxonomy}
      titleAccessory={titleAccessory}
      afterCourse={children}
    />
  );
}

/* =========================
   Sidebar (Aside)
   ========================= */

function Aside({
  mode,
  currentType,
  currentCaseSlug,
  currentPathologySlug,
  collapsed,
  collapseDone,
  setCollapseDone,
  onToggle,
  prefetchRelated,
  isNarrow,
  drawerView,
  setDrawerView,
  closeMobile,

  docBasePath,
  docSubjectSlug,
  docChapterSlug,
  docItemSlug,
  docSectionSlug,
  currentDocSections,
  setCurrentDocSections,
  pubState,
  refreshToken,
  outlineItems,
  activeOutlineId,
  onOutlineNavigate,
}) {
  const [loadingList, setLoadingList] = useState(false);
  const [errList, setErrList] = useState('');
  const [sidebarView, setSidebarView] = useState(() => {
    try {
      return localStorage.getItem(LS_KEY_SIDEBAR_VIEW) === 'outline' ? 'outline' : 'list';
    } catch {
      return 'list';
    }
  });

  const selectSidebarView = (nextView) => {
    const normalizedView = nextView === 'outline' ? 'outline' : 'list';
    setSidebarView(normalizedView);

    try {
      localStorage.setItem(LS_KEY_SIDEBAR_VIEW, normalizedView);
    } catch {}
  };

  const [caseList, setCaseList] = useState([]);
  const [pathoList, setPathoList] = useState([]);

  // DOCS
  const [docItems, setDocItems] = useState(() => (docChapterSlug ? getDocItemsFromSession(docChapterSlug) || [] : []));
  const [docSectionsByItem, setDocSectionsByItem] = useState(() => {
    const map = {};
    if (docItemSlug && Array.isArray(currentDocSections) && currentDocSections.length) {
      map[docItemSlug] = sortListSafe(currentDocSections);
    }
    const byChap = docChapterSlug ? getDocSectionsByChapterFromSession(docChapterSlug) : null;
    if (byChap && typeof byChap === 'object') {
      for (const [k, v] of Object.entries(byChap)) {
        if (Array.isArray(v)) map[k] = sortListSafe(v);
      }
    }
    return map;
  });

  const caseListRef = useRef([]);
  const pathoListRef = useRef([]);
  const docItemsRef = useRef([]);
  const handledSidebarRefreshRef = useRef(refreshToken);
  useEffect(() => {
    caseListRef.current = caseList;
  }, [caseList]);
  useEffect(() => {
    pathoListRef.current = pathoList;
  }, [pathoList]);
  useEffect(() => {
    docItemsRef.current = docItems;
  }, [docItems]);

  // persist "currentDocSections" into local map (for stable chevrons)
  useEffect(() => {
    if (mode !== 'docs') return;
    if (!docItemSlug) return;
    if (!Array.isArray(currentDocSections)) return;

    setDocSectionsByItem((prev) => ({
      ...prev,
      [docItemSlug]: sortListSafe(currentDocSections),
    }));
  }, [mode, docItemSlug, currentDocSections]);

  const hasList =
    mode === 'cases'
      ? Array.isArray(caseList) && caseList.length > 0
      : mode === 'presentation'
        ? Array.isArray(pathoList) && pathoList.length > 0
        : Array.isArray(docItems) && docItems.length > 0;

  // PRESENTATION expanded
  const [expandedPathoSlug, setExpandedPathoSlug] = useState(() => {
    try {
      return localStorage.getItem(LS_KEY_EXPANDED_PATHOLOGY) || '';
    } catch {
      return '';
    }
  });
  const saveExpandedPatho = (slug) => {
    try {
      localStorage.setItem(LS_KEY_EXPANDED_PATHOLOGY, slug || '');
    } catch {}
  };

  // DOC expanded item
  const [expandedDocItemSlug, setExpandedDocItemSlug] = useState(() => {
    try {
      return localStorage.getItem(LS_KEY_EXPANDED_DOC_ITEM) || '';
    } catch {
      return '';
    }
  });
  const saveExpandedDocItem = (slug) => {
    try {
      localStorage.setItem(LS_KEY_EXPANDED_DOC_ITEM, slug || '');
    } catch {}
  };

  useEffect(() => {
    if (mode !== 'presentation') return;
    if (!currentPathologySlug) return;

    setExpandedPathoSlug((prev) => {
      if (prev === currentPathologySlug) return prev;
      saveExpandedPatho(currentPathologySlug);
      return currentPathologySlug;
    });
  }, [mode, currentPathologySlug]);

  useEffect(() => {
    if (mode !== 'docs') return;
    if (!docItemSlug) return;

    setExpandedDocItemSlug((prev) => {
      if (prev === docItemSlug) return prev;
      saveExpandedDocItem(docItemSlug);
      return docItemSlug;
    });
  }, [mode, docItemSlug]);

  // Prefetch for cases/pathologies
  const prefetchedRef = useRef(new Set());
  const prefetchIntent = (kind, slug) => {
    if (!slug) return;
    const key = `${kind}:${slug}`;
    if (prefetchedRef.current.has(key)) return;
    prefetchedRef.current.add(key);

    if (kind === 'pathology') return; // no-op (pas de throw)

    const connection = typeof navigator !== 'undefined' ? navigator.connection : null;
    if (connection?.saveData || connection?.effectiveType === '2g' || connection?.effectiveType === 'slow-2g') return;

    const run = () => prefetchCase(slug, { publicationState: pubState }).catch(() => {});
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      window.requestIdleCallback(run, { timeout: 600 });
    } else {
      setTimeout(run, 0);
    }
  };

  // ---- DOC loaders ----
  async function loadDocItems({ signal, force = false } = {}) {
    if (!docChapterSlug) {
      setDocItems([]);
      return [];
    }

    const cached = getDocItemsFromSession(docChapterSlug);
    if (!force && cached && isDocItemsSessionFresh(docChapterSlug)) {
      const sorted = sortListSafe(cached);
      setDocItems(sorted);
      return sorted;
    }

    const res = await strapiFetch(DOCS_ENDPOINT, {
      params: {
        locale: 'all',
        publicationState: pubState,
        filters: { level: { $eq: 'item' }, parent: { slug: { $eq: docChapterSlug } } },
        fields: ['title', 'slug', 'level', 'order'],
        populate: { cover: { fields: ['url', 'formats'] } },
        sort: ['order:asc', 'title:asc'],
        pagination: { page: 1, pageSize: 500 },
      },
      options: signal ? { signal } : undefined,
    });

    const rows = Array.isArray(res?.data) ? res.data : [];
    const normalized = rows.map(normalizeEntity).filter(Boolean).filter((it) => it.slug);

    const cooked = normalized.map((d) => {
      const coverAttr = d?.cover?.data?.attributes || d?.cover || null;
      const coverUrl = imgUrl(coverAttr, 'thumbnail') || imgUrl(coverAttr) || null;
      return { ...d, coverUrl: coverUrl || null };
    });

    const sorted = sortListSafe(cooked);
    setDocItemsToSession(docChapterSlug, sorted);
    setDocItems(sorted);
    return sorted;
  }

  async function loadDocSectionsForChapter(chapterSlugToLoad, { signal, force = false } = {}) {
    if (!chapterSlugToLoad) return {};

    const cached = getDocSectionsByChapterFromSession(chapterSlugToLoad);
    if (!force && cached && typeof cached === 'object' && isDocSectionsByChapterSessionFresh(chapterSlugToLoad)) {
      const nextMap = {};
      for (const [k, v] of Object.entries(cached)) nextMap[k] = sortListSafe(v);
      return nextMap;
    }

    const res = await strapiFetch(DOCS_ENDPOINT, {
      params: {
        locale: 'all',
        publicationState: pubState,
        filters: {
          level: { $eq: 'section' },
          parent: { parent: { slug: { $eq: chapterSlugToLoad } } },
        },
        fields: ['title', 'slug', 'level', 'excerpt', 'updatedAt', 'order'],
        populate: {
          cover: { fields: ['url', 'formats'] },
          parent: { fields: ['slug'] },
        },
        sort: ['order:asc', 'title:asc'],
        pagination: { page: 1, pageSize: 1200 },
      },
      options: signal ? { signal } : undefined,
    });

    const rows = Array.isArray(res?.data) ? res.data : [];
    const normalized = rows.map(normalizeEntity).filter(Boolean).filter((it) => it.slug);

    const map = {};
    for (const s of normalized) {
      const parentSlug = getParentSlugSafe(s);
      if (!parentSlug) continue;

      const coverAttr = s?.cover?.data?.attributes || s?.cover || null;
      const coverUrl = imgUrl(coverAttr, 'medium') || imgUrl(coverAttr, 'thumbnail') || imgUrl(coverAttr) || null;

      const cooked = { ...s, coverUrl: coverUrl || null };
      if (!map[parentSlug]) map[parentSlug] = [];
      map[parentSlug].push(cooked);
    }

    const sortedMap = {};
    for (const [k, v] of Object.entries(map)) sortedMap[k] = sortListSafe(v);

    setDocSectionsByChapterToSession(chapterSlugToLoad, sortedMap);
    return sortedMap;
  }

  // ---- boot cases list (cases mode) ----
  useEffect(() => {
    if (mode !== 'cases') return;

    let booted = false;

    if (Array.isArray(prefetchRelated) && currentType) {
      const list = prefetchRelated.filter((it) => it?.type === currentType && it?.slug).sort(compareBySlugNumberAsc);
      if (list.length) {
        setCaseList(list);
        booted = true;
      }
    }

    if (!booted && currentType) {
      const cached = getSidebarListFromSession(`cases:${currentType}`) || safeGetSessionJson(`cd-prefetch-${currentType}`);
      if (Array.isArray(cached) && cached.length) {
        const list = cached.filter((it) => it?.slug).sort(compareBySlugNumberAsc);
        setCaseList(list);
        booted = true;
      }
    }

    setLoadingList(!booted);
    setErrList('');
  }, [mode, prefetchRelated, currentType]);

  // ---- boot pathologies list (presentation mode) ----
  useEffect(() => {
    if (mode !== 'presentation') return;

    let booted = false;
    const cached = getSidebarListFromSession('pathologies') || safeGetSessionJson('cd-prefetch-pathologies');
    if (Array.isArray(cached) && cached.length) {
      setPathoList(cached);
      booted = true;
    }

    setLoadingList(!booted);
    setErrList('');
  }, [mode]);

  // ---- boot docs (fast paint) ----
  useEffect(() => {
    if (mode !== 'docs') return;
    if (!docChapterSlug) return;

    setErrList('');

    const cachedItemsRaw = getDocItemsFromSession(docChapterSlug) || [];
    const cachedMap = getDocSectionsByChapterFromSession(docChapterSlug);

    if (cachedMap && typeof cachedMap === 'object') {
      const nextMap = {};
      for (const [k, v] of Object.entries(cachedMap)) nextMap[k] = sortListSafe(v);
      setDocSectionsByItem((prev) => ({ ...prev, ...nextMap }));
    }

    if (cachedItemsRaw.length) {
      const cachedItems = sortListSafe(cachedItemsRaw).map((it) => {
        const hasFromMap = Array.isArray(cachedMap?.[it.slug]) && cachedMap[it.slug].length > 0;
        return { ...it, __hasSections: Boolean(hasFromMap) };
      });
      setDocItems(cachedItems);
    } else {
      setDocItems([]);
    }

    if (docItemSlug) {
      const cachedSecs = getDocSectionsForItemFromSession(docItemSlug);
      if (cachedSecs && Array.isArray(cachedSecs) && typeof setCurrentDocSections === 'function') {
        setCurrentDocSections(sortListSafe(cachedSecs));
      }
    }

    setLoadingList(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, docChapterSlug, docItemSlug]);

  // ---- load sidebar lists (always refresh) ----
  useEffect(() => {
    let ignore = false;
    const controller = new AbortController();
    const forceRefresh = handledSidebarRefreshRef.current !== refreshToken;
    handledSidebarRefreshRef.current = refreshToken;

    async function loadCases() {
      if (!currentType) {
        setCaseList([]);
        setLoadingList(false);
        setErrList('');
        return;
      }

      setErrList('');

      const cached = getSidebarListFromSession(`cases:${currentType}`);
      if (!forceRefresh && cached && isSidebarListFresh(`cases:${currentType}`)) {
        setCaseList(cached.filter((it) => it?.slug).sort(compareBySlugNumberAsc));
        setLoadingList(false);
        return;
      }

      try {
        const res = await strapiFetch(CASES_ENDPOINT, {
          params: {
            locale: 'all',
            publicationState: pubState,
            filters: { type: { $eq: currentType } },
            fields: ['title', 'slug', 'type', 'excerpt'],
            sort: 'slug:asc',
            pagination: { page: 1, pageSize: 500 },
          },
          options: { signal: controller.signal },
        });

        if (ignore) return;

        const rows = Array.isArray(res?.data) ? res.data : [];
        const normalized = rows.map(normalizeEntity).filter(Boolean).filter((it) => it.slug);

        normalized.sort(compareBySlugNumberAsc);
        setCaseList(normalized);

        setSidebarListToSession(`cases:${currentType}`, normalized);
        removeSessionEntry(`cd-prefetch-${currentType}`);
      } catch (e) {
        if (!ignore && !isAbortError(e)) setErrList(e?.message || 'Erreur de chargement');
      } finally {
        if (!ignore) setLoadingList(false);
      }
    }

    async function loadPathologies() {
      setErrList('');

      const cached = getSidebarListFromSession('pathologies');
      if (!forceRefresh && cached && isSidebarListFresh('pathologies')) {
        setPathoList(cached);
        setLoadingList(false);
        return;
      }

      try {
        const res = await strapiFetch(PATHO_ENDPOINT, {
          params: {
            locale: 'all',
            publicationState: pubState,
            fields: ['title', 'slug', 'excerpt'],
            populate: {
              badges: { fields: ['label', 'variant'] }, // ✅ AJOUT
              cases: { fields: ['title', 'slug', 'type'], sort: ['slug:asc'] },
            },
            sort: 'title:asc',
            pagination: { page: 1, pageSize: 400 },
          },
          options: { signal: controller.signal },
        });

        if (ignore) return;

        const rows = Array.isArray(res?.data) ? res.data : [];
        const normalized = rows.map(normalizeEntity).filter(Boolean).filter((it) => it.slug);

        const cooked = normalized.map((p) => {
          const kids = normalizeRelationArray(p?.cases).filter((c) => c?.slug).sort(compareBySlugNumberAsc);
          return { ...p, _children: kids };
        });

        cooked.sort((a, b) => {
          const ta = String(a?.title || a?.slug || '');
          const tb = String(b?.title || b?.slug || '');
          return ta.localeCompare(tb, 'fr', { sensitivity: 'base' });
        });

        setPathoList(cooked);

        // ✅ index + badges pour affichage instant dans l'entête
        try {
          const pathoIndex = {};
          const caseIndex = {};
          for (const p of cooked) {
            if (!p?.slug) continue;

            const badges = normalizeBadgesList(p?.badges);
            const badge = firstBadgeFromList(badges);

            pathoIndex[p.slug] = {
              title: p.title || p.slug,
              badge: badge || null,
              badges,
            };

            const kids = Array.isArray(p._children) ? p._children : [];
            for (const c of kids) {
              if (!c?.slug) continue;
              caseIndex[c.slug] = {
                title: c.title || c.slug,
                pathologySlug: p.slug,
                pathologyTitle: p.title || p.slug,
                pathologyBadge: badge || null,
                pathologyBadges: badges,
              };
            }
          }
          sessionStorage.setItem('cd-patho-index', JSON.stringify({ pathoIndex, caseIndex }));
        } catch {}

        setSidebarListToSession('pathologies', cooked);
        removeSessionEntry('cd-prefetch-pathologies');
      } catch (e) {
        if (!ignore && !isAbortError(e)) setErrList(e?.message || 'Erreur de chargement');
      } finally {
        if (!ignore) setLoadingList(false);
      }
    }

    async function loadDocs() {
      if (!docChapterSlug) {
        setDocItems([]);
        setLoadingList(false);
        setErrList('');
        return;
      }

      setErrList('');

      try {
        const [items, chapterMap] = await Promise.all([
          loadDocItems({ signal: controller.signal, force: forceRefresh }),
          loadDocSectionsForChapter(docChapterSlug, { signal: controller.signal, force: forceRefresh }),
        ]);

        if (ignore) return;

        // Le résultat réseau est autoritaire : les sections supprimées doivent disparaître.
        setDocSectionsByItem(chapterMap);

        const fresh = sortListSafe(items).map((it) => ({
          ...it,
          __hasSections: Array.isArray(chapterMap?.[it.slug]) && chapterMap[it.slug].length > 0,
        }));
        setDocItems(fresh);

        if (docItemSlug) {
          const secs = chapterMap?.[docItemSlug] || [];
          const sortedSecs = sortListSafe(secs);
          if (typeof setCurrentDocSections === 'function') setCurrentDocSections(sortedSecs);
          if (Array.isArray(sortedSecs)) setDocSectionsForItemToSession(docItemSlug, sortedSecs);
        }
      } catch (e) {
        if (!ignore && !isAbortError(e)) setErrList(e?.message || 'Erreur de chargement');
      } finally {
        if (!ignore) setLoadingList(false);
      }
    }

    const hasListNow =
      mode === 'cases'
        ? Array.isArray(caseListRef.current) && caseListRef.current.length > 0
        : mode === 'presentation'
          ? Array.isArray(pathoListRef.current) && pathoListRef.current.length > 0
          : Array.isArray(docItemsRef.current) && docItemsRef.current.length > 0;

    if (!hasListNow) setLoadingList(true);

    if (mode === 'presentation') loadPathologies();
    else if (mode === 'docs') loadDocs();
    else loadCases();

    return () => {
      ignore = true;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, currentType, docChapterSlug, docItemSlug, pubState, refreshToken]);

  const showNavInsteadOfCases = isNarrow && drawerView === 'nav';

  const onAsideTransitionEnd = (e) => {
    if (isNarrow) return;
    if (e.target !== e.currentTarget) return;
    if (e.propertyName !== 'width') return;
    if (collapsed) setCollapseDone(true);
  };

  return (
    <aside
      className={['cd-side', collapsed ? 'is-collapsed' : '', collapsed && collapseDone ? 'is-collapse-done' : ''].join(
        ' '
      )}
      onTransitionEnd={onAsideTransitionEnd}
    >
      <div className="cd-side-inner">
        {showNavInsteadOfCases ? (
          <>
            <div className="cd-side-header">Menu</div>

            <ul className="cd-side-list">
              <li>
                <button
                  type="button"
                  className="cd-side-back"
                  onClick={() => {
                    setDrawerView('cases');
                  }}
                >
                  ← Liste
                </button>
              </li>

              <li>
                <NavLink className="cd-side-link" to="/atlas" onClick={closeMobile}>
                  Atlas
                </NavLink>
              </li>

              <li>
                <NavLink className="cd-side-link" to="/entrainement" onClick={closeMobile}>
                  Entraînement
                </NavLink>
              </li>

              <li>
                <NavLink className="cd-side-link" to="/documentation" onClick={closeMobile}>
                  Documentation
                </NavLink>
              </li>

              <li>
                <NavLink className="cd-side-link" to="/liens-utiles" onClick={closeMobile}>
                  Liens utiles
                </NavLink>
              </li>
            </ul>
          </>
        ) : (
          <>
            {isNarrow && (
              <div className="cd-side-top">
                <button type="button" className="cd-side-back" onClick={() => setDrawerView('nav')}>
                  ← Revenir
                </button>
              </div>
            )}

            <div className="cd-side-view-switch" role="group" aria-label="Affichage de la barre latérale">
              <button
                type="button"
                aria-pressed={sidebarView === 'list'}
                className={sidebarView === 'list' ? 'is-active' : ''}
                onClick={() => selectSidebarView('list')}
              >
                Liste
              </button>
              <button
                type="button"
                aria-pressed={sidebarView === 'outline'}
                className={sidebarView === 'outline' ? 'is-active' : ''}
                onClick={() => selectSidebarView('outline')}
              >
                Plan
              </button>
            </div>

            {sidebarView === 'outline' && (
              <CaseDetailOutline
                items={outlineItems}
                activeId={activeOutlineId}
                onSelect={(headingId) => {
                  if (typeof onOutlineNavigate === 'function') onOutlineNavigate(headingId);
                  if (isNarrow) closeMobile();
                }}
              />
            )}

            {sidebarView === 'list' && loadingList && !hasList && <div className="cd-side-state">Chargement…</div>}
            {sidebarView === 'list' && errList && !loadingList && (
              <div className="cd-side-state error">{errList}</div>
            )}

            {/* DOCS */}
            {sidebarView === 'list' && !errList && mode === 'docs' && docSubjectSlug && docChapterSlug && (
              <ul className="cd-side-list">
                {docItems.map((it) => {
                  const isInItem = it.slug === docItemSlug;
                  const isOpen = expandedDocItemSlug === it.slug;

                  const knownSections =
                    it.slug === docItemSlug
                      ? Array.isArray(currentDocSections)
                        ? sortListSafe(currentDocSections)
                        : []
                      : docSectionsByItem[it.slug] || [];

                  const hasKids = (Array.isArray(knownSections) && knownSections.length > 0) || Boolean(it.__hasSections);

                  const isCurrentItemPage = it.slug === docItemSlug && !docSectionSlug;
                  const isInChild = it.slug === docItemSlug && Boolean(docSectionSlug);

                  const toggle = () => {
                    if (!hasKids) return;
                    setExpandedDocItemSlug((prev) => {
                      const next = prev === it.slug ? '' : it.slug;
                      saveExpandedDocItem(next);
                      return next;
                    });
                  };

                  const itemTo = buildDocPublicPath(docBasePath, {
                    subjectSlug: docSubjectSlug,
                    chapterSlug: docChapterSlug,
                    itemSlug: it.slug,
                  });

                  return (
                    <li key={it.slug}>
                      <div
                        className={[
                          'cd-side-row',
                          hasKids ? 'has-kids' : '',
                          isInItem ? 'is-active' : '',
                          isInChild ? 'has-active-child' : '',
                        ].join(' ')}
                      >
                        {isCurrentItemPage ? (
                          <span className="cd-side-link active cd-is-current" aria-current="page">
                            <span className="cd-side-link-text">{it.title || it.slug}</span>
                          </span>
                        ) : (
                          <Link
                            className="cd-side-link"
                            to={itemTo}
                            state={{ prefetch: { slug: it.slug, title: it.title || it.slug, type: 'doc' } }}
                            onClick={() => {
                              if (hasKids) {
                                setExpandedDocItemSlug(() => {
                                  saveExpandedDocItem(it.slug);
                                  return it.slug;
                                });
                              }
                              if (isNarrow) closeMobile();
                            }}
                          >
                            <span className="cd-side-link-text">{it.title || it.slug}</span>
                          </Link>
                        )}

                        {hasKids ? (
                          <button
                            type="button"
                            className="cd-side-caret"
                            aria-label={isOpen ? 'Réduire' : 'Développer'}
                            aria-expanded={isOpen ? 'true' : 'false'}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              toggle();
                            }}
                          />
                        ) : null}
                      </div>

                      {hasKids && (
                        <div className={['cd-side-sublist', isOpen ? 'is-open' : ''].join(' ')}>
                          <div className="cd-side-sublist-inner">
                            <div className="cd-side-children">
                              {knownSections.map((s) => {
                                const isCurrentSection = it.slug === docItemSlug && s.slug === docSectionSlug;
                                const to = buildDocPublicPath(docBasePath, {
                                  subjectSlug: docSubjectSlug,
                                  chapterSlug: docChapterSlug,
                                  itemSlug: it.slug,
                                  sectionSlug: s.slug,
                                });

                                return (
                                  <div key={s.slug} className="cd-side-child">
                                    {isCurrentSection ? (
                                      <span
                                        className="cd-side-link cd-side-child-link active cd-is-current"
                                        aria-current="page"
                                      >
                                        <span className="cd-side-link-text">{s.title || s.slug}</span>
                                      </span>
                                    ) : (
                                      <Link
                                        className="cd-side-link cd-side-child-link"
                                        to={to}
                                        state={{ prefetch: { slug: s.slug, title: s.title || s.slug, type: 'doc' } }}
                                        onClick={() => {
                                          if (isNarrow) closeMobile();
                                        }}
                                      >
                                        <span className="cd-side-link-text">{s.title || s.slug}</span>
                                      </Link>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {/* CAS D’ENTRAÎNEMENT (Q/R, quiz ou présentation) */}
            {sidebarView === 'list' && !errList && mode === 'cases' && (
              <ul className="cd-side-list">
                {caseList.map((it) => {
                  const isCurrent = it.slug === currentCaseSlug;

                  return (
                    <li key={it.slug}>
                      {isCurrent ? (
                        <span className="cd-side-link active cd-is-current" aria-current="page">
                          <span className="cd-side-link-text">{it.title || it.slug}</span>
                        </span>
                      ) : (
                        <Link
                          className="cd-side-link"
                          to={`/entrainement/cas/${it.slug}`}
                          state={{
                            prefetch: { slug: it.slug, title: it.title || it.slug, type: it.type || currentType || null },
                            breadcrumb: { mode: 'entrainement', case: { slug: it.slug, title: it.title || it.slug } },
                          }}
                          onClick={() => {
                            if (isNarrow) closeMobile();
                          }}
                          onMouseEnter={() => prefetchIntent('case', it.slug)}
                          onFocus={() => prefetchIntent('case', it.slug)}
                          onPointerDown={() => prefetchIntent('case', it.slug)}
                        >
                          <span className="cd-side-link-text">{it.title || it.slug}</span>
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {/* PRESENTATION (atlas) */}
            {sidebarView === 'list' && !errList && mode === 'presentation' && (
              <ul className="cd-side-list">
                {pathoList.map((p) => {
                  const isCurrentPatho = p.slug === currentPathologySlug && !currentCaseSlug;

                  const kids = Array.isArray(p._children) ? p._children : [];
                  const hasKids = kids.length > 0;
                  const isOpen = hasKids && expandedPathoSlug === p.slug;

                  const isInChild = p.slug === currentPathologySlug && Boolean(currentCaseSlug);

                  const toggle = () => {
                    if (!hasKids) return;
                    setExpandedPathoSlug((prev) => {
                      const next = prev === p.slug ? '' : p.slug;
                      saveExpandedPatho(next);
                      return next;
                    });
                  };

                  const badges = normalizeBadgesList(p?.badges);
                  const badge = firstBadgeFromList(badges);

                  return (
                    <li key={p.slug}>
                      <div
                        className={[
                          'cd-side-row',
                          hasKids ? 'has-kids' : '',
                          p.slug === currentPathologySlug ? 'is-active' : '',
                          isInChild ? 'has-active-child' : '',
                        ].join(' ')}
                        onClick={(e) => {
                          if (!hasKids) return;
                          if (e.target?.closest?.('.cd-side-caret')) return;
                          if (p.slug === currentPathologySlug) toggle();
                        }}
                      >
                        {isCurrentPatho ? (
                          <span className="cd-side-link active cd-is-current" aria-current="page">
                            <span className="cd-side-link-text">{p.title || p.slug}</span>
                          </span>
                        ) : (
                          <Link
                            className="cd-side-link"
                            to={`/atlas/${p.slug}`}
                            state={{
                              breadcrumb: {
                                mode: 'atlas',
                                pathology: { slug: p.slug, title: p.title || p.slug, badge: badge || null, badges },
                                case: null,
                              },
                              prefetch: { slug: p.slug, title: p.title || p.slug, type: 'presentation', badges: p?.badges ?? null },
                            }}
                            onClick={() => {
                              if (hasKids) {
                                setExpandedPathoSlug(() => {
                                  saveExpandedPatho(p.slug);
                                  return p.slug;
                                });
                              }
                              if (isNarrow) closeMobile();
                            }}
                            onMouseEnter={() => prefetchIntent('pathology', p.slug)}
                            onFocus={() => prefetchIntent('pathology', p.slug)}
                            onPointerDown={() => prefetchIntent('pathology', p.slug)}
                          >
                            <span className="cd-side-link-text">{p.title || p.slug}</span>
                          </Link>
                        )}

                        <button
                          type="button"
                          className="cd-side-caret"
                          aria-label={isOpen ? 'Réduire' : 'Développer'}
                          aria-expanded={isOpen ? 'true' : 'false'}
                          disabled={!hasKids}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            toggle();
                          }}
                        />
                      </div>

                      {hasKids && (
                        <div className={['cd-side-sublist', isOpen ? 'is-open' : ''].join(' ')}>
                          <div className="cd-side-sublist-inner">
                            <div className="cd-side-children">
                              {kids.map((ch) => {
                                const isCurrentChild = p.slug === currentPathologySlug && ch.slug === currentCaseSlug;

                                return (
                                  <div key={ch.slug} className="cd-side-child">
                                    {isCurrentChild ? (
                                      <span
                                        className="cd-side-link cd-side-child-link active cd-is-current"
                                        aria-current="page"
                                      >
                                        <span className="cd-side-link-text">{ch.title || ch.slug}</span>
                                      </span>
                                    ) : (
                                      <Link
                                        className="cd-side-link cd-side-child-link"
                                        to={`/atlas/${p.slug}/${ch.slug}`}
                                        state={{
                                          breadcrumb: {
                                            mode: 'atlas',
                                            pathology: { slug: p.slug, title: p.title || p.slug, badge: badge || null, badges },
                                            case: { slug: ch.slug, title: ch.title || ch.slug },
                                          },
                                          prefetch: {
                                            slug: ch.slug,
                                            title: ch.title || ch.slug,
                                            type: ch.type || 'presentation',
                                          },
                                        }}
                                        onClick={() => {
                                          if (isNarrow) closeMobile();
                                        }}
                                        onMouseEnter={() => prefetchIntent('case', ch.slug)}
                                        onFocus={() => prefetchIntent('case', ch.slug)}
                                        onPointerDown={() => prefetchIntent('case', ch.slug)}
                                      >
                                        <span className="cd-side-link-text">{ch.title || ch.slug}</span>
                                      </Link>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}

        {!isNarrow && (
          <button
            type="button"
            title={collapsed ? 'Développer la barre latérale' : 'Réduire la barre latérale'}
            aria-label={collapsed ? 'Développer la barre latérale' : 'Réduire la barre latérale'}
            className="cd-side-toggle"
            onClick={() => {
              if (collapsed && !collapseDone) return;
              onToggle();
            }}
          >
            {collapsed ? (
              <BottomExpandIcon className="expandButtonIcon_H1n0" />
            ) : (
              <BottomCollapseIcon className="collapseSidebarButtonIcon_DI0B" />
            )}
          </button>
        )}
      </div>
    </aside>
  );
}
