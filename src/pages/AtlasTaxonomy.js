// src/pages/AtlasTaxonomy.js
// Registre commun au routeur et au catalogue Atlas ; aucun état d'interface.
import { strapiFetch } from '../lib/strapi';

export const ATLAS_HOME = '/atlas';
const ENDPOINT = import.meta.env.VITE_ATLAS_TAXONOMY_ENDPOINT || '/atlas-taxonomy';
let cache = null;
let caseExclusionsCache = null;
let pending = null;

export function getCachedAtlasTaxonomy() { return cache; }
// null = champ absent/invalide ; {} = aucune exclusion. Ne jamais afficher
// une liste non filtrée si les exclusions n'ont pas réellement été lues.
export function getCachedAtlasCaseExclusions() { return caseExclusionsCache; }

export function normalizeAtlasCaseExclusions(value) {
  // Un JSON Strapi non initialisé est null et ne contient aucune exclusion.
  if (value === null) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = [];
  for (const [id, slugs] of Object.entries(value)) {
    if (!id || id.trim() !== id || !Array.isArray(slugs) ||
      !slugs.every((slug) => typeof slug === 'string' && slug.length > 0 && slug.trim() === slug)) return null;
    entries.push([id, [...new Set(slugs)]]);
  }
  return Object.fromEntries(entries);
}

export function loadAtlasTaxonomy() {
  if (cache) return Promise.resolve(cache);
  if (pending) return pending;
  // Requête partagée : aucun consommateur ne doit annuler celle des autres.
  pending = Promise.resolve().then(() => strapiFetch(ENDPOINT, {
    params: { fields: ['taxonomy', 'caseExclusions'] },
  })).then((response) => {
    const node = response?.data ?? response;
    const entity = node?.attributes ?? node;
    const taxonomy = entity?.taxonomy ?? response?.taxonomy;
    if (!taxonomy || typeof taxonomy !== 'object' || !Array.isArray(taxonomy.categories)) {
      throw new Error('Taxonomie Atlas absente ou invalide.');
    }
    caseExclusionsCache = normalizeAtlasCaseExclusions(
      Object.prototype.hasOwnProperty.call(entity || {}, 'caseExclusions')
        ? entity.caseExclusions : response?.caseExclusions
    );
    cache = taxonomy;
    return taxonomy;
  }).finally(() => { pending = null; });
  return pending;
}

// Les ID Obsidian restent stables lors d'un renommage. Le préfixe ~id-
// distingue les ID non standard des segments lisibles.
function routeSegment(id, prefix) {
  const value = String(id);
  const pattern = new RegExp(`^${prefix}[a-z0-9]+(?:_[a-z0-9]+)*$`);
  return pattern.test(value)
    ? value.slice(prefix.length).replace(/_/g, '-')
    : `~id-${encodeURIComponent(value)}`;
}

export function atlasThemePath(group) {
  const segment = group.unthemed ? '~sans-theme' : routeSegment(group.key.slice('theme:'.length), 'theme_');
  return `${ATLAS_HOME}/${segment}`;
}

export function atlasCategoryPath(group, category) {
  return `${atlasThemePath(group)}/${routeSegment(category.key, 'cat_')}`;
}

export function normalizeAtlasPath(pathname) {
  try {
    return pathname.replace(/\/+$/, '').split('/').map((part) => encodeURIComponent(decodeURIComponent(part))).join('/');
  } catch { return pathname; }
}

// On reconnaît uniquement les chemins de rubriques déclarées par la taxonomie,
// pas une liste de noms de thèmes codée en dur. Les autres chemins conservent
// le contrat historique /atlas/:pathologySlug/:caseSlug?.
let indexedTaxonomy = null;
let indexedPaths = null;
function cataloguePaths(taxonomy) {
  if (indexedTaxonomy === taxonomy && indexedPaths) return indexedPaths;
  const groups = new Map();
  const paths = new Set([ATLAS_HOME]);
  const unthemed = { key: 'theme:__unthemed__', unthemed: true };
  for (const theme of taxonomy?.themes || []) {
    const id = String(theme?.id || '').trim();
    if (!id) continue;
    const group = { key: `theme:${id}`, unthemed: false };
    groups.set(id, group);
    paths.add(normalizeAtlasPath(atlasThemePath(group)));
  }
  for (const category of taxonomy?.categories || []) {
    const key = String(category?.id || '').trim();
    if (!key) continue;
    const group = groups.get(String(category?.themeId || '').trim()) || unthemed;
    paths.add(normalizeAtlasPath(atlasThemePath(group)));
    paths.add(normalizeAtlasPath(atlasCategoryPath(group, { key })));
  }
  indexedTaxonomy = taxonomy;
  indexedPaths = paths;
  return paths;
}

export function resolveAtlasCataloguePath(pathname, taxonomy) {
  const path = normalizeAtlasPath(pathname);
  const paths = cataloguePaths(taxonomy);
  // Les nouveaux chemins exacts sont prioritaires en cas de collision.
  if (paths.has(path)) return { kind: 'catalogue', path };
  // Compatibilité avec les favoris de la version précédente.
  const legacyPrefix = `${ATLAS_HOME}/theme/`;
  if (path.startsWith(legacyPrefix)) {
    const canonical = `${ATLAS_HOME}/${path.slice(legacyPrefix.length)}`;
    if (paths.has(canonical) && canonical !== ATLAS_HOME) return { kind: 'redirect', path: canonical };
  }
  return { kind: 'detail' };
}
