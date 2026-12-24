// src/pages/AtlasExplorer.jsx
// Navigation et catalogue Atlas. L’ordre est fourni par la taxonomie Strapi.
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigationType } from 'react-router-dom';
import PageTitle from '../components/PageTitle';
import Breadcrumbs from '../components/Breadcrumbs';
import { BottomExpandIcon, BottomCollapseIcon } from '../components/Icons';
import './AtlasExplorer.css';
import { ATLAS_HOME, atlasThemePath, atlasCategoryPath, normalizeAtlasPath, getCachedAtlasTaxonomy } from './AtlasTaxonomy';
export { atlasThemePath, atlasCategoryPath } from './AtlasTaxonomy';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
const EMPTY = [];
// Les modules de cours et de cas associés ne sont chargés qu'en vue catégorie.
// Le sommaire et les vues de thème restent légers.
const AtlasCategoryArticle = lazy(() => import('./CaseDetail').then((module) => ({
  default: module.AtlasCategoryArticle,
})));
const AtlasCategoryCases = lazy(() => import('./AtlasCategoryCases'));
// Même préférence de repliage que CaseDetail.
const LS_KEY_COLLAPSE = 'cd-sidebar-collapsed';
const UNTHEMED_GROUP = 'theme:__unthemed__';
const categoryKey = (node) => `category:${node.key}`;
const subcategoryKey = (category, node) => `${categoryKey(category)}/subcategory:${node.key}`;
const subdivisionKey = (category, subcategory, node) => `${subcategoryKey(category, subcategory)}/subdivision:${node.key}`;
const anchorId = (key) => `atlas-section-${encodeURIComponent(key)}`;
const formatNumber = (n) => String(n).padStart(2, '0');
// Les mêmes chemins sont utilisés par le routeur et le catalogue.
export function buildAtlasNavigation(groups) {
  const index = new Map();
  for (const group of groups) {
    index.set(normalizeAtlasPath(atlasThemePath(group)), { group, key: group.key, trail: [group.key] });
    for (const category of group.categories) {
      const key = categoryKey(category);
      index.set(normalizeAtlasPath(atlasCategoryPath(group, category)), { group, category, key, trail: [group.key, key] });
    }
  }
  return index;
}

// Les catégories v5 ou sans thème restent visibles, après les thèmes connus.
// Aucun thème vide n’est affiché : le catalogue représente les fiches du tab actif.
export function groupAtlasThemes(sections, themes) {
  const groups = [];
  const byId = new Map();
  for (const theme of themes || EMPTY) {
    if (!theme.id || byId.has(theme.id)) continue;
    const group = { key: `theme:${theme.id}`, label: theme.label, categories: [], unthemed: false };
    byId.set(theme.id, group);
    groups.push(group);
  }
  const unthemed = { key: UNTHEMED_GROUP, label: 'Sans thème', categories: [], unthemed: true };
  for (const category of sections || EMPTY) {
    (byId.get(category.themeId) || unthemed).categories.push(category);
  }
  if (unthemed.categories.length) groups.push(unthemed);
  return groups.filter((group) => group.categories.length).map((group, index) => ({
    ...group, number: group.unthemed ? null : index + 1,
  }));
}

function Chevron() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5" /></svg>;
}

function NavNode({ label, level, nodeKey, activeKey, activeTrail, expanded, onToggle, to, children }) {
  const hasChildren = Boolean(children);
  const open = hasChildren && Boolean(expanded[nodeKey]);
  const current = activeKey === nodeKey;
  const activeChild = !current && activeTrail.includes(nodeKey);
  const childrenId = `${anchorId(nodeKey)}-nav`;
  return (
    <div className={`atlas-explorer-nav-node atlas-explorer-nav-node--${level}`}>
      <div className={`atlas-explorer-nav-line atlas-explorer-nav-line--${level}${hasChildren ? ' has-kids' : ''}${current ? ' is-active' : ''}${activeChild ? ' has-active-child' : ''}`}>
        <Link to={to} className="atlas-explorer-nav-choice"
          aria-current={current ? 'page' : undefined}><span className="atlas-explorer-nav-text">{label}</span></Link>
        {hasChildren && (
          <button type="button" className="atlas-explorer-expander"
            aria-label={`${open ? 'Replier' : 'Déplier'} : ${label}`} aria-expanded={open}
            aria-controls={childrenId} onClick={() => onToggle(nodeKey)} />
        )}
      </div>
      {hasChildren && (
        <div id={childrenId} className={`atlas-explorer-nav-sublist${open ? ' is-open' : ''}`} aria-hidden={!open}>
          <div className="atlas-explorer-nav-sublist-inner">
            <div className="atlas-explorer-nav-children">{children}</div>
          </div>
        </div>
      )}
    </div>
  );
}

function GeneralLinks({ items = EMPTY, renderGeneralLink }) {
  if (!items.length) return null;
  return <div className="atlas-explorer-general-links" aria-label="Fiches générales">
    {items.map((item, index) => renderGeneralLink(item, index))}
  </div>;
}

function Pathologies({ items = EMPTY, label, renderItem }) {
  if (!items.length) return null;
  return <div className="atlas-explorer-pathologies" aria-label={label || 'Pathologies'}>
    {items.map((item, i) => <div className="atlas-explorer-pathology" key={item.documentId || item.id || item.slug || i}
      title={item.title || undefined}>
      {renderItem(item, i, 'atlas-list')}
    </div>)}
  </div>;
}

// Équilibrer les deux colonnes sur l’ensemble des panneaux, en conservant
// l’ordre de la taxonomie à l’intérieur de chacune. Pour les petits groupes,
// rechercher la meilleure partition ; pour les grands, comparer plusieurs
// partitions peu coûteuses. Le premier panneau reste toujours à gauche.
export function packAtlasPanels(heights, gap) {
  const n = heights.length;
  if (!n) return { positions: [], height: 0 };
  const weights = heights.map((height) => height + gap);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let best = null;
  const consider = (columns, left) => {
    const imbalance = Math.abs(total - 2 * left);
    const switches = columns.reduce((count, column, i) => count + (i > 0 && column !== columns[i - 1] ? 1 : 0), 0);
    if (!best || imbalance < best.imbalance - 0.01 ||
      (Math.abs(imbalance - best.imbalance) <= 0.01 && switches < best.switches)) {
      best = { columns: [...columns], imbalance, switches };
    }
  };
  // Point de départ : partitions contiguës, favorables à la lecture verticale.
  let left = 0;
  for (let split = 1; split <= n; split++) {
    left += weights[split - 1];
    consider(weights.map((_, i) => i < split ? 0 : 1), left);
  }
  if (n <= 16) {
    const columns = Array(n).fill(0);
    const visit = (index, sum) => {
      if (index === n) { consider(columns, sum); return; }
      columns[index] = 0; visit(index + 1, sum + weights[index]);
      columns[index] = 1; visit(index + 1, sum);
    };
    visit(1, weights[0]);
  } else {
    // Pas de recherche exponentielle sur les très grandes catégories.
    for (const order of [weights.map((_, i) => i), weights.map((_, i) => i).sort((a, b) => weights[b] - weights[a] || a - b)]) {
      const sums = [0, 0], columns = Array(n).fill(0);
      for (const i of order) {
        const column = sums[0] <= sums[1] ? 0 : 1;
        columns[i] = column; sums[column] += weights[i];
      }
      const first = columns[0];
      consider(columns.map((c) => c ^ first), sums[first]);
    }
  }
  const bottoms = [0, 0];
  const positions = heights.map((height, i) => {
    const column = best.columns[i], top = bottoms[column];
    bottoms[column] += height + gap;
    return { column, top };
  });
  return { positions, height: Math.max(...bottoms) - gap };
}

// Deux petits groupes consécutifs peuvent occuper les deux emplacements
// d'une seule demi-largeur. Chaque groupe conserve son titre, ses liens,
// son identité et sa fiche ; aucune fusion de catégories ni modification d'ordre.
export function groupAtlasPanelUnits(subcategories = EMPTY) {
  const units = [];
  const isCompact = (sub) =>
    sub?.directItems?.length === 1 && !sub?.subdivisions?.length;
  for (let i = 0; i < subcategories.length; i += 1) {
    const current = subcategories[i];
    const next = subcategories[i + 1];
    if (isCompact(current) && isCompact(next)) {
      units.push([current, next]);
      i += 1;
    } else {
      units.push([current]);
    }
  }
  return units;
}

// Les panneaux à subdivisions sont des rangées pleine largeur.
// Chaque série contiguë de panneaux simples reste optimisée indépendamment,
// pour ne jamais déplacer un panneau d'un côté à l'autre d'une classification.
export function splitAtlasPanelRows(units = EMPTY) {
  const rows = [];
  for (const unit of units) {
    const wide = unit.some((sub) => Boolean(sub?.subdivisions?.length));
    const previous = rows[rows.length - 1];
    if (!wide && previous && !previous.wide) {
      previous.units.push(unit);
    } else {
      rows.push({ wide, units: [unit] });
    }
  }
  return rows;
}

function MasonryPanels({ children, singleWide = true }) {
  const ref = useRef(null);
  const single = singleWide && Array.isArray(children) && children.length === 1;
  useIsomorphicLayoutEffect(() => {
    const grid = ref.current;
    if (!grid || typeof ResizeObserver === 'undefined') return undefined;
    let frame = 0;
    const panels = Array.from(grid.children);
    const setProperty = (el, name, value) => {
      if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
    };
    const layout = () => {
      frame = 0;
      const css = window.getComputedStyle(grid);
      if (css.getPropertyValue('--ax-panel-columns').trim() !== '2' || grid.clientWidth === 0) {
        grid.classList.remove('is-packed');
        grid.style.removeProperty('--ax-packed-height');
        return;
      }
      const gap = Number.parseFloat(css.columnGap) || 0;
      // Mesurer une fois les panneaux à leur largeur finale.
      grid.classList.add('is-packed');
      const heights = panels.map((panel) => panel.getBoundingClientRect().height);
      const packed = packAtlasPanels(heights, gap);
      panels.forEach((panel, i) => {
        setProperty(panel, '--ax-panel-top', `${packed.positions[i].top}px`);
        setProperty(panel, '--ax-panel-left', packed.positions[i].column ? 'calc((100% + var(--ax-panel-gap)) / 2)' : '0px');
      });
      setProperty(grid, '--ax-packed-height', `${packed.height}px`);
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(layout);
    };
    layout();
    const observer = new ResizeObserver(schedule);
    observer.observe(grid);
    panels.forEach((panel) => observer.observe(panel));
    return () => {
      observer.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [children]);
  return <div ref={ref} className={`atlas-explorer-panels${single ? ' atlas-explorer-panels--single' : ''}`}>{children}</div>;
}

// Un titre de page, et non un bandeau de catalogue, comme dans CaseDetail.
function CatalogueTitle({ label, children }) {
  return (
    <div className="atlas-explorer-catalogue-title">
      <div className="atlas-explorer-catalogue-title-copy">
        <PageTitle description="">{label}</PageTitle>
      </div>
      {children}
    </div>
  );
}

function CategoryGeneralContent({ title, items, categoryCases, children }) {
  // Exception : si plusieurs fiches générales sont rattachées à la même
  // catégorie, une seule est montée à la fois (numéros de sources non ambigus).
  const [selectedSlug, setSelectedSlug] = useState(items[0].slug);
  const item = items.find((entry) => entry.slug === selectedSlug) || items[0];
  const titleAccessory = items.length > 1 ? (
    <label className="atlas-explorer-general-select">
      <span>Fiche générale</span>
      <select value={item.slug} onChange={(event) => setSelectedSlug(event.target.value)}>
        {items.map((entry) => (
          <option key={entry.slug} value={entry.slug}>{entry.title || entry.slug}</option>
        ))}
      </select>
    </label>
  ) : null;

  return (
    <Suspense fallback={
      <>
        <CatalogueTitle label={title} />
        {titleAccessory}
        <p className="atlas-explorer-general-loading" role="status">Chargement de la fiche générale…</p>
        {children}
      </>
    }>
      <AtlasCategoryArticle
        item={item}
        title={title}
        taxonomy={getCachedAtlasTaxonomy()}
        titleAccessory={titleAccessory}
        categoryCases={categoryCases}
      >
        {children}
      </AtlasCategoryArticle>
    </Suspense>
  );
}

function Category({ category, focused, open, onToggle, to, headingLevel, renderItem, renderGeneralLink }) {
  const node = category;
  const key = categoryKey(category);
  const generalItems = Array.from(new Map(
    (node.generalItems || EMPTY).filter((item) => item?.slug).map((item) => [item.slug, item])
  ).values());
  const integrated = focused && generalItems.length > 0;
  const categoryCases = focused ? (
    <Suspense fallback={null}><AtlasCategoryCases category={category} /></Suspense>
  ) : null;
  const hasBody = Boolean(node.directItems?.length || category.subcategories?.length);
  const isOpen = hasBody && (focused || open);
  const bodyId = `${anchorId(key)}-body`;
  const listHeadingId = `${bodyId}-title`;
  const Heading = `h${headingLevel}`;
  // La liste intégrée a son propre h2, donc ses sous-catégories deviennent h3.
  const bodyHeadingLevel = integrated ? headingLevel + 1 : headingLevel;
  const SubHeading = `h${Math.min(bodyHeadingLevel + 1, 6)}`;
  const DivHeading = `h${Math.min(bodyHeadingLevel + 2, 6)}`;
  const links = (items) => <GeneralLinks items={items} renderGeneralLink={renderGeneralLink} />;
  const cards = (entry) => <Pathologies items={entry.directItems} label={`${entry.label} — fiches`} renderItem={renderItem} />;
  const renderSubdivision = (sub, div) => (
    <section key={div.key} className="atlas-explorer-subdivision" id={anchorId(subdivisionKey(category, sub, div))}>
      <div className="atlas-explorer-subdivision-heading"><DivHeading>{div.label}</DivHeading>{links(div.generalItems)}</div>
      {cards(div)}
    </section>
  );
  const renderSubcategory = (sub) => (
    <section key={sub.key} className="atlas-explorer-panel" id={anchorId(subcategoryKey(category, sub))}>
      <div className="atlas-explorer-panel-heading"><SubHeading>{sub.label}</SubHeading>{links(sub.generalItems)}</div>
      <div className="atlas-explorer-panel-body">
        {cards(sub)}
        {(sub.subdivisions || EMPTY).map((div) => renderSubdivision(sub, div))}
      </div>
    </section>
  );
  const units = isOpen ? groupAtlasPanelUnits(category.subcategories || EMPTY) : EMPTY;
  const panelRows = splitAtlasPanelRows(units);
  const body = (
    <div id={bodyId} hidden={!isOpen} className="atlas-explorer-category-body">
      {isOpen && <>
        {cards(node)}
        {units.length > 0 && (
          <div className="atlas-explorer-panel-rows">
            {panelRows.map((row) => (
              <MasonryPanels
                key={row.units[0][0].key}
                singleWide={row.wide || (units.length === 1 && units[0].length === 1)}
              >
                {row.units.map((unit) => unit.length === 1
                  ? renderSubcategory(unit[0])
                  : (
                    <div className="atlas-explorer-panel-pair" key={`pair:${JSON.stringify(unit.map((sub) => sub.key))}`}>
                      {unit.map(renderSubcategory)}
                    </div>
                  ))}
              </MasonryPanels>
            ))}
          </div>
        )}
      </>}
    </div>
  );

  return (
    <section className={`atlas-explorer-category ${focused ? 'atlas-explorer-category--focused' : ''} ${isOpen ? 'is-open' : ''}`}
      id={anchorId(key)} tabIndex={-1} aria-label={node.label}>
      {integrated ? (
        <CategoryGeneralContent key={key} title={node.label} items={generalItems} categoryCases={categoryCases}>
          {hasBody && (
            <section className="atlas-explorer-category-list" aria-labelledby={listHeadingId} data-no-lightbox="1">
              <h2 id={listHeadingId} className="cd-children-title">Pathologies</h2>
              {body}
            </section>
          )}
        </CategoryGeneralContent>
      ) : (
        <>
          {focused ? (
            <CatalogueTitle label={node.label}>{links(node.generalItems)}</CatalogueTitle>
          ) : (
            <div className="atlas-explorer-title-row">
              {hasBody && <button type="button" className="atlas-explorer-category-expander" aria-expanded={isOpen} aria-controls={bodyId}
                aria-label={`${isOpen ? 'Replier' : 'Déplier'} : ${node.label}`} onClick={onToggle}><Chevron /></button>}
              <Heading><Link className="atlas-explorer-category-focus" to={to}>{node.label}</Link></Heading>
              {generalItems.length > 0 ? (
                <div className="atlas-explorer-general-links">
                  <Link to={to} className="atlas-ui-general-pathology-link"
                    aria-label={`Consulter la fiche générale dans la catégorie : ${node.label}`}>
                    <span className="atlas-ui-general-pathology-kicker">
                      {generalItems.length > 1 ? 'Fiches générales' : 'Fiche générale'}
                    </span>
                  </Link>
                </div>
              ) : links(node.generalItems)}
            </div>
          )}
          {body}
          {categoryCases}
        </>
      )}
    </section>
  );
}

// Vite découvre les couvertures locales au build. Aucun appel vers un fichier
// absent, aucune modification du JSON Strapi et aucun nom de thème codé en dur.
// Exemple : src/assets/atlas-themes/pathologies-infectieuses.webp
const themeCoverFiles = import.meta.glob('../assets/atlas-themes/*.{webp,jpg,jpeg,png,avif}', {
  eager: true, query: '?url', import: 'default',
});
const themeCovers = new Map();
const coverExtensions = ['webp', 'avif', 'jpg', 'jpeg', 'png'];
for (const [file, url] of Object.entries(themeCoverFiles).sort(([a], [b]) =>
  coverExtensions.indexOf(a.split('.').pop()) - coverExtensions.indexOf(b.split('.').pop()) || a.localeCompare(b))) {
  const slug = file.split('/').pop().replace(/\.[^.]+$/, '');
  if (!themeCovers.has(slug)) themeCovers.set(slug, url);
}

// Le sommaire et le bandeau utilisent exactement la même couverture,
// identifiée par le segment d'URL du thème.
function getThemeCover(group) {
  if (group.unthemed) return null;
  const slug = atlasThemePath(group).slice(ATLAS_HOME.length + 1);
  return themeCovers.get(slug) || null;
}

function ThemeCover({ cover, className, eager = false }) {
  if (!cover) return null;
  return (
    <img key={cover} className={className} src={cover}
      alt="" aria-hidden="true" loading={eager ? 'eager' : 'lazy'} decoding="async"
      onError={(event) => { event.currentTarget.hidden = true; }} />
  );
}

function ThemeBanner({ group }) {
  const cover = getThemeCover(group);
  // Sans illustration (par exemple « Sans thème »), garder le titre
  // de page habituel au lieu d'imposer un bandeau vide.
  if (!cover) return <CatalogueTitle label={group.label} />;
  return (
    <div className="atlas-explorer-theme-banner-frame">
      <div className="atlas-explorer-theme-banner">
        <ThemeCover cover={cover} className="atlas-explorer-theme-banner-cover" eager />
        <div className="atlas-explorer-theme-banner-caption">
          <h1>{group.label}</h1>
        </div>
      </div>
    </div>
  );
}

function ContentsThemeCard({ group }) {
  const to = atlasThemePath(group);
  return (
    <Link className="atlas-explorer-contents-theme" to={to}>
      <ThemeCover cover={getThemeCover(group)} className="atlas-explorer-contents-cover" />
      <div className="atlas-explorer-contents-theme-caption">
        {group.number !== null && <span className="atlas-explorer-theme-number">{formatNumber(group.number)}</span>}
        <h2>{group.label}</h2>
        <Chevron />
      </div>
    </Link>
  );
}

function Contents({ groups, showThemeHeadings }) {
  return (
    <nav className={`atlas-explorer-contents ${showThemeHeadings ? '' : 'atlas-explorer-contents--flat'}`} aria-label="Table des matières">
      <div className="atlas-explorer-contents-grid">
        {groups.map((group) => (
          <div className="atlas-explorer-contents-group" key={group.key}>
            {showThemeHeadings && <ContentsThemeCard group={group} />}
            <ul className="atlas-explorer-contents-list">
              {group.categories.map((cat) => <li key={cat.key}><Link to={atlasCategoryPath(group, cat)}>{cat.label}</Link></li>)}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}

export default function AtlasExplorer({ sections = EMPTY, themes = EMPTY, renderItem, renderGeneralLink }) {
  const groups = useMemo(() => groupAtlasThemes(sections, themes), [sections, themes]);
  const showThemeHeadings = themes.length > 0;
  const { pathname, key: locationKey } = useLocation();
  const navigationType = useNavigationType();
  const [expanded, setExpanded] = useState({});
  const [openCategories, setOpenCategories] = useState({});
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const [collapsedDesktop, setCollapsedDesktop] = useState(() => {
    try { return window.localStorage.getItem(LS_KEY_COLLAPSE) === '1'; }
    catch { return false; }
  });
  const toggleSidebar = () => {
    const next = !collapsedDesktop;
    setCollapsedDesktop(next);
    try { window.localStorage.setItem(LS_KEY_COLLAPSE, next ? '1' : '0'); } catch {}
  };
  const mainRef = useRef(null);
  const explorerRef = useRef(null);
  const [sidebarDock, setSidebarDock] = useState(null);
  useIsomorphicLayoutEffect(() => {
    const explorer = explorerRef.current;
    if (!explorer || typeof window === 'undefined') return undefined;

    let frame = 0;
    const readDock = () => {
      frame = 0;
      if (window.innerWidth <= 740) {
        setSidebarDock((previous) => previous === null ? previous : null);
        return;
      }

      const rect = explorer.getBoundingClientRect();

      // Préférer le bandeau entier plutôt que les seuls liens du menu.
      // Les sélecteurs couvrent les navbar classiques et les rôles ARIA.
      const headers = Array.from(document.querySelectorAll(
        'header, [role="banner"], .site-header, .app-header, .navbar, .topbar, nav'
      ))
        .filter((element) => !explorer.contains(element))
        .map((element) => element.getBoundingClientRect())
        .filter((bounds) =>
          bounds.top >= -12 && bounds.top <= 12 &&
          bounds.bottom > 32 && bounds.height <= 180 &&
          bounds.width >= window.innerWidth * 0.5
        );
      const headerBottom = headers.length
        ? Math.max(...headers.map((bounds) => bounds.bottom))
        : 94; // Repli si la navbar n'a pas de sélecteur identifiable.
      const next = {
        top: Math.max(0, headerBottom),
        left: rect.left,
      };
      setSidebarDock((previous) => previous &&
        Math.abs(previous.top - next.top) < 0.5 &&
        Math.abs(previous.left - next.left) < 0.5
        ? previous : next
      );
    };

    const scheduleRead = () => {
      if (!frame) frame = window.requestAnimationFrame(readDock);
    };
    readDock();
    window.addEventListener('resize', scheduleRead, { passive: true });
    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(scheduleRead) : null;
    observer?.observe(explorer);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', scheduleRead);
      observer?.disconnect();
    };
  }, []);

  // L'URL est la seule source de vérité pour le focus : navigation directe,
  // actualisation et historique navigateur suivent tous le même chemin.
  const navigationIndex = useMemo(() => buildAtlasNavigation(groups), [groups]);
  const active = navigationIndex.get(normalizeAtlasPath(pathname));
  const activeKey = active?.key || '';
  const isHome = normalizeAtlasPath(pathname) === ATLAS_HOME;
  const displayedGroups = active ? [active.group] : EMPTY;
  // Même composant et même contrat (label/to) que CaseDetail.
  const breadcrumbItems = active ? [
    { label: 'Accueil', to: '/' },
    { label: 'Atlas', to: ATLAS_HOME },
    ...(!active.category || showThemeHeadings ? [{
      label: active.group.label,
      to: active.category ? atlasThemePath(active.group) : null,
    }] : []),
    ...(active.category ? [{ label: active.category.label, to: null }] : []),
  ] : EMPTY;
  const toggle = (key) => setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  const activeGroupKey = active?.group.key;
  useEffect(() => {
    if (activeGroupKey) setExpanded((prev) => prev[activeGroupKey] ? prev : { ...prev, [activeGroupKey]: true });
    setMobileNavigationOpen(false);
  }, [pathname, locationKey, activeGroupKey]);
  useIsomorphicLayoutEffect(() => {
    // Sur Précédent/Suivant, ne pas écraser la restauration native du scroll.
    if (typeof window === 'undefined' || navigationType === 'POP') return undefined;
    const frame = window.requestAnimationFrame(() => mainRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' }));
    return () => window.cancelAnimationFrame(frame);
  }, [pathname, navigationType]);
  const commonNav = { activeKey, activeTrail: active?.trail || EMPTY, expanded, onToggle: toggle };
  const renderCategoryNav = (group, category) => (
    <NavNode key={category.key} {...commonNav} level="category" label={category.label}
      nodeKey={categoryKey(category)} to={atlasCategoryPath(group, category)} />
  );

  return (
    <div ref={explorerRef} className={`atlas-explorer ${mobileNavigationOpen ? 'atlas-explorer--mobile-open' : ''} ${sidebarDock ? 'atlas-explorer--sidebar-fixed' : ''} ${collapsedDesktop ? 'atlas-explorer--sidebar-collapsed' : ''}`}
      style={sidebarDock ? { '--ax-header-offset': `${sidebarDock.top}px`, '--ax-sidebar-left': `${sidebarDock.left}px` } : undefined}>
      <button type="button" className="atlas-explorer-mobile-toggle" onClick={() => setMobileNavigationOpen((open) => !open)}
        aria-expanded={mobileNavigationOpen} aria-controls="atlas-explorer-navigation">
        {mobileNavigationOpen ? 'Masquer la navigation' : 'Afficher la navigation de l’Atlas'}
      </button>
      <aside className="atlas-explorer-sidebar" id="atlas-explorer-navigation" aria-label="Navigation de l’Atlas">
        <div className="atlas-explorer-sidebar-inner">
          <div className="atlas-explorer-sidebar-header" id="atlas-explorer-sidebar-home">
            <Link to={ATLAS_HOME} className={`atlas-explorer-all-categories ${isHome ? 'is-active' : ''}`} aria-current={isHome ? 'page' : undefined}>Table des matières</Link>
          </div>
          <nav className="atlas-explorer-nav" id="atlas-explorer-sidebar-list" aria-label="Thèmes et catégories">
            {groups.map((group) => showThemeHeadings ? (
              <NavNode key={group.key} {...commonNav} level="theme" label={group.label} nodeKey={group.key} to={atlasThemePath(group)}>
                {group.categories.map((category) => renderCategoryNav(group, category))}
              </NavNode>
            ) : <div key={group.key}>{group.categories.map((category) => renderCategoryNav(group, category))}</div>)}
          </nav>
          <button type="button" className="atlas-explorer-sidebar-toggle"
            aria-controls="atlas-explorer-sidebar-home atlas-explorer-sidebar-list" aria-expanded={!collapsedDesktop}
            title={collapsedDesktop ? 'Développer la barre latérale' : 'Réduire la barre latérale'}
            aria-label={collapsedDesktop ? 'Développer la barre latérale' : 'Réduire la barre latérale'}
            onClick={toggleSidebar}>
            {collapsedDesktop ? <BottomExpandIcon className="expandButtonIcon_H1n0" /> : <BottomCollapseIcon className="collapseSidebarButtonIcon_DI0B" />}
          </button>
        </div>
      </aside>
      <div className="atlas-explorer-main" ref={mainRef}>
        {isHome ? <>
          <div className="page-header display-page-header atlas-explorer-home-header">
            <div className="display-page-header-row">
              <div className="display-page-header-copy">
                <PageTitle description="Atlas de pathologies orales, variations physiologiques de la muqueuse et cas cliniques associés.">Atlas</PageTitle>
              </div>
            </div>
          </div>
          <Contents groups={groups} showThemeHeadings={showThemeHeadings} />
        </> : active ? (
          <div className="atlas-explorer-breadcrumb-header">
            <Breadcrumbs items={breadcrumbItems} />
          </div>
        ) : (
          <div className="atlas-explorer-route-missing" role="status">
            <h1>Rubrique introuvable</h1>
            <p>Cette rubrique n’est plus disponible dans la taxonomie publiée.</p>
            <Link to={ATLAS_HOME}>Revenir à la table des matières</Link>
          </div>
        )}
        {displayedGroups.map((group) => {
          const focusedCategory = active?.category;

          return (
            <section key={group.key} className="atlas-explorer-theme" id={anchorId(group.key)} tabIndex={-1} aria-label={group.label}>
              {!focusedCategory && <ThemeBanner group={group} />}
              <div className="atlas-explorer-category-grid">
                {(focusedCategory ? [focusedCategory] : group.categories).map((category) => (
                  <Category key={category.key} category={category} focused={Boolean(focusedCategory)}
                    open={Boolean(openCategories[categoryKey(category)])}
                    onToggle={() => setOpenCategories((prev) => ({ ...prev, [categoryKey(category)]: !prev[categoryKey(category)] }))}
                    to={atlasCategoryPath(group, category)}
                    headingLevel={focusedCategory ? 1 : 2}
                    renderItem={renderItem} renderGeneralLink={renderGeneralLink} />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
