// src/pages/AtlasExplorer.jsx
// Navigation latérale et catalogue des pathologies : propres à la page Atlas.
// Strapi, ses clés de classification et le rendu des fiches restent gérés par
// CasCliniques.jsx via les props `sections`, `renderItem` et `renderGeneralLink`.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import './AtlasExplorer.css';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/* ================================================================
   EXPLORATEUR DE L'ATLAS
   Navigation documentaire : catégories > sous-catégories > subdivisions.
   Consomme les sections existantes, sans changement de schéma Strapi.
   Ce composant ne concerne pas les pages Entraînement.
   ================================================================ */
export default function AtlasExplorer({ sections, renderItem, renderGeneralLink }) {
  // Entrée dans l’Atlas : aucune sélection = TOUTES les catégories en continu.
  // Une sélection dans le sommaire sert uniquement à isoler une branche.
  const [selectedKey, setSelectedKey] = useState('');
  const [expandedCategories, setExpandedCategories] = useState({});
  const [expandedSubcategories, setExpandedSubcategories] = useState({});
  // Sur petit écran, rendre les catégories directement accessibles à l’arrivée.
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(true);
  const mainRef = useRef(null);
  const explorerRef = useRef(null);
  const [sidebarDock, setSidebarDock] = useState(null);

  // Le sommaire reste ancré au bord inférieur réel de la navbar. Avec
  // position: sticky, il glissait de sa position initiale jusqu'au « top »
  // CSS pendant les premiers pixels de scroll et pouvait passer sous la navbar.
  // Mesurer sa position horizontale permet d'utiliser position: fixed sans
  // le faire sortir visuellement de la grille à deux colonnes.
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
      const firstColumn = window.getComputedStyle(explorer)
        .gridTemplateColumns.split(/\s+/)[0];
      const width = Number.parseFloat(firstColumn);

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
        width: Number.isFinite(width) && width > 0 ? width : 292,
      };
      setSidebarDock((previous) => previous &&
        Math.abs(previous.top - next.top) < 0.5 &&
        Math.abs(previous.left - next.left) < 0.5 &&
        Math.abs(previous.width - next.width) < 0.5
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

  // Ne jamais supposer que l'ancienne sélection existe dans l'onglet courant.
  // La taxonomie peut différer d'un tab Strapi à l'autre.
  const active = useMemo(() => {
    for (const category of sections) {
      const categoryKey = `category:${category.key}`;
      if (selectedKey === categoryKey) return { category, subcategory: null, subdivision: null };
      for (const subcategory of category.subcategories || []) {
        const subcategoryKey = `subcategory:${subcategory.key}`;
        if (selectedKey === subcategoryKey) return { category, subcategory, subdivision: null };
        for (const subdivision of subcategory.subdivisions || []) {
          if (selectedKey === `subdivision:${subdivision.key}`) {
            return { category, subcategory, subdivision };
          }
        }
      }
    }
    return { category: null, subcategory: null, subdivision: null };
  }, [sections, selectedKey]);

  const currentCategoryKey = active.category ? `category:${active.category.key}` : '';
  const currentSubcategoryKey = active.subcategory ? `subcategory:${active.subcategory.key}` : '';
  const currentSubdivisionKey = active.subdivision ? `subdivision:${active.subdivision.key}` : '';
  const activeKey = currentSubdivisionKey || currentSubcategoryKey || currentCategoryKey;

  const selectNode = (key, categoryKey = '', subcategoryKey = '') => {
    setSelectedKey(key);
    // Une seule branche ouverte lorsqu’on choisit un titre dans le sommaire.
    if (categoryKey) setExpandedCategories({ [categoryKey]: true });
    if (subcategoryKey) setExpandedSubcategories({ [subcategoryKey]: true });
    else setExpandedSubcategories({});
    setMobileNavigationOpen(false);
    if (mainRef.current) mainRef.current.scrollIntoView({ behavior: 'auto', block: 'start' });
  };

  // Les branches du sommaire sont repliées au départ. Leur dépliage ne
  // filtre jamais le contenu principal : seul le choix d'un titre le fait.
  const isCategoryOpen = (key) => Boolean(expandedCategories[key]);
  const isSubcategoryOpen = (key) => Boolean(expandedSubcategories[key]);

  const showAllCategories = () => {
    setSelectedKey('');
    setExpandedCategories({});
    setExpandedSubcategories({});
    setMobileNavigationOpen(false);
    mainRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' });
  };

  // Les fiches générales sont des accès associés au titre de leur rubrique.
  // Elles ne sont jamais affichées comme des cartes de pathologies ordinaires.
  const renderGeneralLinks = (items = []) => {
    if (!items.length) return null;
    return (
      <div className="atlas-explorer-general-links" aria-label="Fiches générales">
        {items.map((item, index) => renderGeneralLink(item, index))}
      </div>
    );
  };

  const renderPathologies = (items = [], label = 'Pathologies') => {
    if (!items.length) return null;
    return (
      <div className="atlas-explorer-pathologies" aria-label={label}>
        {items.map((item, i) => (
          <div className="atlas-explorer-pathology" key={`direct:${item.documentId || item.id || item.slug || i}`}>
            {renderItem(item, i, 'list')}
          </div>
        ))}
      </div>
    );
  };

  const selectedCategory = active.category;
  const selectedSubcategory = active.subcategory;
  const selectedSubdivision = active.subdivision;
  // Aucun élément sélectionné : afficher chaque catégorie, de la première
  // à la dernière, avec toutes ses sous-catégories, subdivisions et fiches.
  const displayedCategories = selectedCategory ? [selectedCategory] : sections;

  return (
    <div
      ref={explorerRef}
      className={`atlas-explorer ${mobileNavigationOpen ? 'atlas-explorer--mobile-open' : ''} ${sidebarDock ? 'atlas-explorer--sidebar-fixed' : ''}`}
      style={sidebarDock ? {
        '--ax-header-offset': `${sidebarDock.top}px`,
        '--ax-sidebar-left': `${sidebarDock.left}px`,
        '--ax-sidebar-width': `${sidebarDock.width}px`,
      } : undefined}
    >
      <button
        type="button"
        className="atlas-explorer-mobile-toggle"
        onClick={() => setMobileNavigationOpen((open) => !open)}
        aria-expanded={mobileNavigationOpen}
        aria-controls="atlas-explorer-navigation"
      >
        {mobileNavigationOpen ? 'Masquer le sommaire' : 'Afficher le sommaire de l’Atlas'}
      </button>
      <aside className="atlas-explorer-sidebar" id="atlas-explorer-navigation" aria-label="Sommaire de l'Atlas">
        <div className="atlas-explorer-sidebar-header">
          <div className="atlas-explorer-sidebar-title">Atlas</div>
          <div className="atlas-explorer-sidebar-subtitle">Pathologies orales</div>
        </div>
        <nav className="atlas-explorer-nav" aria-label="Catégories et subdivisions">
          <button
            type="button"
            className={`atlas-explorer-all-categories ${!selectedCategory ? 'is-active' : ''}`}
            onClick={showAllCategories}
            aria-current={!selectedCategory ? 'page' : undefined}
          >
            Toutes les catégories
          </button>
          {sections.map((category) => {
            const categoryKey = `category:${category.key}`;
            const hasChildren = Boolean(category.subcategories?.length);
            const open = hasChildren && isCategoryOpen(categoryKey);
            return (
              <div className="atlas-explorer-nav-category" key={category.key}>
                <div className={`atlas-explorer-nav-line atlas-explorer-nav-line--category ${activeKey === categoryKey ? 'is-active' : ''}`}>
                  {hasChildren ? (
                    <button
                      className={`atlas-explorer-expander ${open ? 'is-open' : ''}`}
                      type="button"
                      aria-label={`${open ? 'Replier' : 'Déplier'} : ${category.label}`}
                      aria-expanded={open}
                      onClick={() => {
                        setExpandedCategories(open ? {} : { [categoryKey]: true });
                        setExpandedSubcategories({});
                      }}
                    ><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg></button>
                  ) : <span className="atlas-explorer-expander-placeholder" />}
                  <button className="atlas-explorer-nav-choice" type="button" onClick={() => selectNode(categoryKey, categoryKey)} aria-current={activeKey === categoryKey ? 'page' : undefined}>
                    {category.label}
                  </button>
                </div>
                {open && (
                  <div className="atlas-explorer-nav-children">
                    {(category.subcategories || []).map((subcategory) => {
                      const subcategoryKey = `subcategory:${subcategory.key}`;
                      const hasSubdivisions = Boolean(subcategory.subdivisions?.length);
                      const subOpen = hasSubdivisions && isSubcategoryOpen(subcategoryKey);
                      return (
                        <div key={subcategory.key} className="atlas-explorer-nav-subcategory">
                          <div className={`atlas-explorer-nav-line atlas-explorer-nav-line--subcategory ${activeKey === subcategoryKey ? 'is-active' : ''}`}>
                            {hasSubdivisions ? (
                              <button
                                className={`atlas-explorer-expander ${subOpen ? 'is-open' : ''}`}
                                type="button"
                                aria-label={`${subOpen ? 'Replier' : 'Déplier'} : ${subcategory.label}`}
                                aria-expanded={subOpen}
                                onClick={() => setExpandedSubcategories((state) => ({ ...state, [subcategoryKey]: !subOpen }))}
                              ><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg></button>
                            ) : <span className="atlas-explorer-expander-placeholder" />}
                            <button className="atlas-explorer-nav-choice" type="button" onClick={() => selectNode(subcategoryKey, categoryKey, subcategoryKey)} aria-current={activeKey === subcategoryKey ? 'page' : undefined}>
                              {subcategory.label}
                            </button>
                          </div>
                          {subOpen && (
                            <div className="atlas-explorer-nav-children atlas-explorer-nav-children--subdivisions">
                              {subcategory.subdivisions.map((subdivision) => {
                                const subdivisionKey = `subdivision:${subdivision.key}`;
                                return (
                                  <button
                                    key={subdivision.key}
                                    type="button"
                                    className={`atlas-explorer-nav-leaf ${activeKey === subdivisionKey ? 'is-active' : ''}`}
                                    onClick={() => selectNode(subdivisionKey, categoryKey, subcategoryKey)}
                                    aria-current={activeKey === subdivisionKey ? 'page' : undefined}
                                  >{subdivision.label}</button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
      </aside>
      <div className="atlas-explorer-main" ref={mainRef}>
        {!selectedCategory && <h1 className="atlas-explorer-sr-only">Atlas des pathologies orales</h1>}
        {displayedCategories.map((category) => {
          const isFocusedCategory = selectedCategory?.key === category.key;
          const focusedSubcategory = isFocusedCategory ? selectedSubcategory : null;
          const focusedSubdivision = isFocusedCategory ? selectedSubdivision : null;
          const visibleSubcategories = focusedSubcategory
            ? [focusedSubcategory]
            : category.subcategories || [];
          const displayedTitle =
            focusedSubdivision?.label || focusedSubcategory?.label || category.label;
          const displayedGeneralItems =
            focusedSubdivision?.generalItems || focusedSubcategory?.generalItems || category.generalItems;
          // Titres cohérents dans les deux modes : un h1 unique pour l'Atlas
          // complet, ou pour la rubrique sélectionnée quand on l'isole.
          const CategoryHeading = selectedCategory ? 'h1' : 'h2';
          const SubcategoryHeading = selectedCategory ? 'h2' : 'h3';
          const SubdivisionHeading = selectedCategory ? 'h3' : 'h4';

          return (
            <section
              className="atlas-explorer-category"
              key={category.key}
              aria-label={category.label}
            >
              <div className="atlas-explorer-title-row">
                <CategoryHeading>{displayedTitle}</CategoryHeading>
                {renderGeneralLinks(displayedGeneralItems)}
              </div>
              {!focusedSubcategory && renderPathologies(category.directItems, `${category.label} — fiches`)}
              <div className={`atlas-explorer-panels ${focusedSubcategory ? 'atlas-explorer-panels--focused' : ''}`}>
                {visibleSubcategories.map((subcategory) => {
                  const visibleSubdivisions = focusedSubdivision
                    ? [focusedSubdivision]
                    : subcategory.subdivisions || [];
                  return (
                    <section key={subcategory.key} className="atlas-explorer-panel" aria-label={subcategory.label}>
                      <div className="atlas-explorer-panel-heading">
                        <SubcategoryHeading>{subcategory.label}</SubcategoryHeading>
                        {/* Éviter de répéter la puce quand ce titre est déjà affiché en haut. */}
                        {!focusedSubcategory && renderGeneralLinks(subcategory.generalItems)}
                      </div>
                      <div className="atlas-explorer-panel-body">
                        {!focusedSubdivision && renderPathologies(subcategory.directItems, `${subcategory.label} — fiches`)}
                        {visibleSubdivisions.map((subdivision) => (
                          <section className="atlas-explorer-subdivision" key={subdivision.key} aria-label={subdivision.label}>
                            <div className="atlas-explorer-subdivision-heading">
                              <SubdivisionHeading>{subdivision.label}</SubdivisionHeading>
                              {/* Une subdivision ciblée possède déjà sa fiche générale dans le grand titre. */}
                              {!focusedSubdivision && renderGeneralLinks(subdivision.generalItems)}
                            </div>
                            {renderPathologies(subdivision.directItems, subdivision.label)}
                          </section>
                        ))}
                      </div>
                    </section>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
