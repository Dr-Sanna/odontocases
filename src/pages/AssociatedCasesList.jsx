// src/pages/AssociatedCasesList.jsx
// Rendu commun des cas associés (fiche Atlas et catégorie).
import { Link } from 'react-router-dom';
import { prefetchCase } from '../lib/caseCache';
import '../styles/AssociatedCasesList.css';

const PUB_STATE = import.meta.env.DEV ? 'preview' : 'live';

/** Tri numérique par slug (extrait le premier groupe de chiffres). */
export function compareBySlugNumberAsc(a, b) {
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

// Le contrat Strapi externalCases contient des références Zotero, pas des
// documents de la collection Cases. Le préfixe correspond à caseExclusions.
export function normalizeExternalCases(value) {
  if (!Array.isArray(value)) return [];
  const byKey = new Map();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const citekey = typeof raw.citekey === 'string' ? raw.citekey.trim() : '';
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!citekey || !title || typeof raw.url !== 'string' || byKey.has(citekey)) continue;
    let url;
    try {
      url = new URL(raw.url.trim());
    } catch {
      continue;
    }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue;
    byKey.set(citekey, {
      external: true,
      citekey,
      slug: `zotero:${citekey}`,
      title,
      source: typeof raw.source === 'string' ? raw.source.trim() : '',
      url: url.href,
    });
  }
  return [...byKey.values()];
}

// Les clés internes et Zotero sont des identifiants distincts.
export function associatedCaseIdentity(item) {
  return item.external ? item.slug : `internal:${item.slug}`;
}

export function compareAssociatedCases(a, b) {
  const aExternal = a?.external === true;
  const bExternal = b?.external === true;
  if (aExternal !== bExternal) return aExternal ? 1 : -1;
  if (!aExternal) return compareBySlugNumberAsc(a, b);
  return a.title.localeCompare(b.title, 'fr', { numeric: true, sensitivity: 'base' })
    || a.citekey.localeCompare(b.citekey, 'fr', { sensitivity: 'variant' });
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

function ExternalCaseIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false">
      <path d="M13 5h6v6M19 5l-9 9" />
      <path d="M19 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h4" />
    </svg>
  );
}

// Cas internes : vraie fiche parente. Cas externes : source, sans route locale.
export default function AssociatedCasesList({ entries = [], headingId = 'cd-related-cases-title' }) {
  if (!entries.length) return null;
  const orderedEntries = [...entries].sort((a, b) => compareAssociatedCases(a.caseItem, b.caseItem));
  return (
    <section className="cd-children cd-related" aria-labelledby={headingId}>
      <div className="cd-related-head">
        <h2 id={headingId} className="cd-children-title">Cas cliniques associés</h2>
      </div>
      <ul className="cd-associated-cases-list">
        {orderedEntries.map(({ caseItem: c, pathology }, index) => c.external === true ? (
          <li key={associatedCaseIdentity(c)} className={`cd-associated-case-item cd-associated-case-item--external${index > 0 && !orderedEntries[index - 1].caseItem.external ? ' cd-associated-case-item--external-start' : ''}`}>
            <a href={c.url} target="_blank" rel="noopener noreferrer"
              className="cd-associated-case-link"
              title="Ouvrir la ressource externe dans un nouvel onglet">
              <span className="cd-associated-case-icon" aria-hidden="true"><ExternalCaseIcon /></span>
              <span className="cd-associated-case-external-copy">
                <span className="cd-associated-case-title">{c.title}</span>
                <span className="cd-associated-case-meta">Ressource externe{c.source ? ` · ${c.source}` : ''}</span>
              </span>
            </a>
          </li>
        ) : (
          <li key={associatedCaseIdentity(c)} className="cd-associated-case-item">
            <Link
              to={`/atlas/${pathology.slug}/${c.slug}`}
              state={{
                breadcrumb: {
                  mode: 'atlas',
                  pathology,
                  case: { slug: c.slug, title: c.title || c.slug },
                },
                prefetch: { slug: c.slug, title: c.title || c.slug, type: c.type || 'presentation' },
              }}
              className="cd-associated-case-link"
              onMouseEnter={() => prefetchCase(c.slug, { publicationState: PUB_STATE }).catch(() => {})}
              onFocus={() => prefetchCase(c.slug, { publicationState: PUB_STATE }).catch(() => {})}
              onPointerDown={() => prefetchCase(c.slug, { publicationState: PUB_STATE }).catch(() => {})}
            >
              <span className="cd-associated-case-icon" aria-hidden="true"><AssociatedCaseIcon /></span>
              <span className="cd-associated-case-title">{c.title || c.slug}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
