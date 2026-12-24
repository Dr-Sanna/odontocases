// src/pages/AtlasCategoryCases.jsx
import { useEffect, useMemo, useState } from 'react';
import { strapiFetch, isAbortError } from '../lib/strapi';
import { getCachedAtlasCaseExclusions } from './AtlasTaxonomy';
import AssociatedCasesList, { associatedCaseIdentity, compareAssociatedCases, normalizeExternalCases } from './AssociatedCasesList';
import './CaseDetail.css';

const PATHO_ENDPOINT = import.meta.env.VITE_PATHO_ENDPOINT || '/pathologies';
const BATCH_SIZE = 20;
const PARALLEL_BATCHES = 3;
// Comme le catalogue, ce cache est uniquement mémoire (F5 = nouvelles données).
// Il ne conserve que les relations légères et ne modifie aucun cache CaseDetail.
const relationCache = new Map();
const EMPTY = [];

// Collecte exhaustive des cas liés aux fiches de la catégorie : à tous les
// niveaux, y compris les fiches générales. En cas de doublon, privilégier la
// pathologie individuelle comme lien plutôt que la fiche de cours générale.
export function collectCategoryPathologies(category) {
  const normal = [], general = [];
  const visit = (node) => {
    if (!node) return;
    normal.push(...(node.directItems || EMPTY));
    general.push(...(node.generalItems || EMPTY));
    for (const child of node.subcategories || EMPTY) visit(child);
    for (const child of node.subdivisions || EMPTY) visit(child);
  };
  visit(category);
  const seen = new Set();
  return [...normal, ...general].filter((item) => {
    if (!item?.slug || seen.has(item.slug)) return false;
    seen.add(item.slug);
    return true;
  });
}

function entity(node) { return node?.attributes ? { id: node.id, ...node.attributes } : node; }
function relationCases(value) {
  const array = Array.isArray(value) ? value : value === null ? EMPTY
    : Array.isArray(value?.data) ? value.data
      : value?.data === null ? EMPTY : value?.results;
  return Array.isArray(array) ? array.map(entity).filter((item) => item?.slug) : null;
}

async function fetchBatch(slugs, signal) {
  const result = new Map();
  let page = 1, pageCount = 1;
  do {
    const response = await strapiFetch(PATHO_ENDPOINT, {
      params: {
        filters: { slug: { $in: slugs } },
        fields: ['title', 'slug', 'externalCases'],
        populate: { cases: { fields: ['title', 'slug', 'type'], sort: ['slug:asc'] } },
        sort: 'slug:asc', locale: 'all', publicationState: 'live',
        pagination: { page, pageSize: BATCH_SIZE },
      },
      options: { signal },
    });
    if (!Array.isArray(response?.data)) throw new Error('Réponse Strapi invalide.');
    for (const raw of response.data) {
      const p = entity(raw);
      if (!p?.slug || !slugs.includes(p.slug)) continue;
      const cases = relationCases(p.cases);
      if (!cases) throw new Error('La relation cases n’est pas accessible pour une fiche Atlas.');
      // Ne pas perdre de cas si plusieurs locales de la même fiche sont retournées.
      const previous = result.get(p.slug) || EMPTY;
      const external = normalizeExternalCases(p.externalCases);
      const byIdentity = new Map([...previous, ...cases, ...external].map((c) => [associatedCaseIdentity(c), c]));
      result.set(p.slug, [...byIdentity.values()]);
    }
    const count = Number(response?.meta?.pagination?.pageCount);
    pageCount = Number.isFinite(count) && count > 0 ? count : 1;
    page += 1;
  } while (page <= pageCount);
  if (slugs.some((slug) => !result.has(slug))) {
    throw new Error('Certaines fiches Atlas ne sont plus disponibles. Actualise la page.');
  }
  return result;
}

export async function fetchCategoryCaseRelations(slugs, signal) {
  const unique = [...new Set(slugs)].filter(Boolean);
  const missing = unique.filter((slug) => !relationCache.has(slug));
  const batches = [];
  for (let i = 0; i < missing.length; i += BATCH_SIZE) batches.push(missing.slice(i, i + BATCH_SIZE));
  // Au maximum trois requêtes parallèles, sans une requête par pathologie.
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL_BATCHES, batches.length) }, async () => {
    while (next < batches.length) {
      const batch = batches[next++];
      const result = await fetchBatch(batch, signal);
      if (signal?.aborted) throw new Error('Chargement annulé.');
      for (const [slug, cases] of result) relationCache.set(slug, cases);
    }
  }));
  return new Map(unique.map((slug) => [slug, relationCache.get(slug) || EMPTY]));
}

// L'exclusion est un couple (catégorie, slug interne ou zotero:citekey),
// jamais une relation pathologie/cas. Dédoublonnage par identité de cas.
export function buildCategoryCaseEntries(pathologies, relations, caseExclusions, categoryId) {
  if (!caseExclusions) return EMPTY;
  const excluded = new Set(Object.prototype.hasOwnProperty.call(caseExclusions, categoryId)
    ? caseExclusions[categoryId] : EMPTY);
  const rows = new Map();
  for (const p of pathologies) {
    for (const c of relations.get(p.slug) || EMPTY) {
      if (!c?.slug || excluded.has(c.slug)) continue;
      const identity = associatedCaseIdentity(c);
      if (rows.has(identity)) continue;
      rows.set(identity, {
        caseItem: c,
        pathology: { slug: p.slug, title: p.title || p.slug },
      });
    }
  }
  return [...rows.values()].sort((a, b) => compareAssociatedCases(a.caseItem, b.caseItem));
}

export default function AtlasCategoryCases({ category }) {
  const pathologies = useMemo(() => collectCategoryPathologies(category), [category]);
  const signature = JSON.stringify(pathologies.map((p) => p.slug).sort());
  const exclusions = getCachedAtlasCaseExclusions();
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(null);
  useEffect(() => {
    const slugs = JSON.parse(signature);
    if (!slugs.length || !exclusions) return undefined;
    let ignore = false;
    const controller = new AbortController();
    setLoaded(null);
    fetchCategoryCaseRelations(slugs, controller.signal).then((relations) => {
      if (!ignore) setLoaded({ signature, attempt, relations });
    }).catch((error) => {
      if (!ignore && !isAbortError(error)) {
        console.warn('[Atlas] Chargement des cas associés :', error?.message || error);
        setLoaded({ signature, attempt, error: true });
      }
    });
    return () => { ignore = true; controller.abort(); };
  }, [signature, exclusions, attempt]);

  if (!pathologies.length) return null;
  if (!exclusions) return <p className="atlas-category-cases-state" role="alert">
    Impossible de vérifier les exclusions des cas cliniques. Actualise la page.
  </p>;
  const current = loaded?.signature === signature && loaded?.attempt === attempt ? loaded : null;
  if (!current) return <p className="atlas-category-cases-state" role="status">Chargement des cas cliniques associés…</p>;
  if (current.error) return <div className="atlas-category-cases-state" role="alert">
    Impossible de charger les cas cliniques associés.
    <button type="button" className="atlas-explorer-general-retry" onClick={() => setAttempt((n) => n + 1)}>Réessayer</button>
  </div>;
  const entries = buildCategoryCaseEntries(pathologies, current.relations, exclusions, category.id || category.key);
  return <AssociatedCasesList entries={entries} headingId="atlas-category-related-cases-title" />;
}
