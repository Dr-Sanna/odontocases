// src/pages/CasCliniquesRouter.jsx
import { lazy, Suspense, useEffect, useState } from 'react';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { ATLAS_HOME, getCachedAtlasTaxonomy, loadAtlasTaxonomy, normalizeAtlasPath, resolveAtlasCataloguePath } from './AtlasTaxonomy';

const CasCliniques = lazy(() => import('./CasCliniques'));
const CaseDetail = lazy(() => import('./CaseDetail'));
const Aleatoire = lazy(() => import('./Aléatoire'));

function RouteFallback() {
  return <div className="cd-state">Chargement…</div>;
}

// Le premier segment peut désigner un thème OU une fiche de pathologie.
// La taxonomie publiée arbitre, y compris au chargement direct d'une URL.
function AtlasRoute({ parts }) {
  const { pathname, search, hash } = useLocation();
  const isHome = normalizeAtlasPath(pathname) === ATLAS_HOME;
  const [taxonomy, setTaxonomy] = useState(getCachedAtlasTaxonomy);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const available = getCachedAtlasTaxonomy() || taxonomy;
  const needsTaxonomy = !isHome && !available;
  useEffect(() => {
    if (!needsTaxonomy) return undefined;
    let ignore = false;
    setError(null);
    loadAtlasTaxonomy().then((data) => {
      if (!ignore) setTaxonomy(data);
    }).catch((err) => {
      if (!ignore) setError(err?.message || 'Impossible de charger la taxonomie.');
    });
    return () => { ignore = true; };
  }, [needsTaxonomy, attempt]);
  if (isHome) return <CasCliniques />;
  if (needsTaxonomy) {
    if (error) return <div className="cd-state error" role="alert">
      <p>{error}</p>
      <button type="button" onClick={() => { setError(null); setAttempt((n) => n + 1); }}>Réessayer</button>
    </div>;
    return <RouteFallback />;
  }
  const route = resolveAtlasCataloguePath(pathname, available);
  if (route.kind === 'redirect') return <Navigate replace to={`${route.path}${search}${hash}`} />;
  if (route.kind === 'catalogue') return <CasCliniques />;
  return <CaseDetail kind="cas-presentation" pathologySlug={parts[0] || null} caseSlug={parts[1] || null} />;
}

export default function CasCliniquesRouter() {
  const { pathname } = useLocation();
  const splat = (useParams()['*'] || '').replace(/^\/+/, '');
  const parts = splat.split('/').filter(Boolean);
  const isAtlasNamespace = pathname === '/atlas' || pathname.startsWith('/atlas/');

  let content;

  if (isAtlasNamespace) {
    content = <AtlasRoute parts={parts} />;
  } else if (parts.length === 0) {
    content = <CasCliniques />;
  } else if (
    (parts[0] === 'qr' || parts[0] === 'quiz' || parts[0] === 'presentation') &&
    parts.length === 1
  ) {
    content = <CasCliniques />;
  } else if (parts[0] === 'aleatoire' && parts.length === 1) {
    content = <Aleatoire />;
  } else if (parts[0] === 'cas') {
    const slug = parts[1] || null;
    content = slug ? <CaseDetail kind="cas" slug={slug} /> : <CasCliniques />;
  } else {
    content = <CasCliniques />;
  }

  return <Suspense fallback={<RouteFallback />}>{content}</Suspense>;
}
