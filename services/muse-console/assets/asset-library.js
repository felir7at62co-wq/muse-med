/** Browse and inspect grouped asset records, and refresh the cloud catalog in place. */
(() => {
  'use strict';
  const library = document.querySelector('[data-asset-library]');
  if (!library || library.hasAttribute('data-enhanced')) return;
  const search = library.querySelector('[data-asset-search]');
  const heading = library.querySelector('[data-asset-title]');
  const summary = library.querySelector('[data-asset-summary]');
  const empty = library.querySelector('[data-asset-empty]');
  const categories = library.querySelector('[data-asset-categories]');
  const gallery = library.querySelector('[data-asset-groups]');
  const pages = library.querySelector('[data-asset-page]');
  const readGroups = () => [...gallery.querySelectorAll('[data-asset-group]')].map(element => ({
    element,
    category: element.dataset.assetGroup,
    rows: [...element.querySelectorAll('[data-asset-row]')].map(element => ({
      element,
      terms: element.dataset.assetTerms.toLocaleLowerCase(),
      count: element.querySelectorAll('[data-column="images"] [data-asset-open]').length,
    })),
  }));
  let groups = readGroups();
  let category = '';

  function filterRows() {
    const query = search.value.trim().toLocaleLowerCase();
    let recordCount = 0;
    let imageCount = 0;
    for (const group of groups) {
      let matches = false;
      const active = !category || category === group.category;
      for (const row of group.rows) {
        const show = active && row.terms.includes(query);
        row.element.hidden = !show;
        if (show) {
          matches = true;
          recordCount++;
          imageCount += row.count;
        }
      }
      group.element.hidden = !matches;
    }
    empty.hidden = recordCount > 0;
    pages.hidden = !pages.firstElementChild || (category !== '' && category !== 'project');
    empty.textContent = groups.length ? '没有匹配的资产记录' : '暂无资产记录';
    const countText = recordCount.toLocaleString('zh-CN') + ' 条记录 · ' + imageCount.toLocaleString('zh-CN') + ' 张' + summary.dataset.imageLabel;
    if (summary.textContent !== countText) summary.textContent = countText;
  }

  function activateCategory(value) {
    const buttons = [...categories.querySelectorAll('[data-asset-category]')];
    category = buttons.some(button => button.dataset.assetCategory === value) ? value : '';
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.assetCategory === category));
    filterRows();
  }

  search.addEventListener('input', filterRows);
  categories.addEventListener('click', event => {
    const button = event.target.closest('[data-asset-category]');
    if (button) activateCategory(button.dataset.assetCategory);
  });

  const viewer = library.querySelector('[data-asset-viewer]');
  const figure = viewer.querySelector('figure');
  const image = viewer.querySelector('img');
  const original = viewer.querySelector('[data-original]');
  const title = viewer.querySelector('h2');
  const previous = viewer.querySelector('[data-previous]');
  const next = viewer.querySelector('[data-next]');
  let group = [];
  let position = 0;

  function showActualSize(enabled) {
    viewer.toggleAttribute('data-actual-size', enabled);
    original.setAttribute('aria-pressed', String(enabled));
    figure.scrollTo(0, 0);
  }

  function display(index) {
    if (index < 0 || index >= group.length) return;
    position = index;
    const link = group[position];
    const label = link.querySelector('img').alt;
    title.textContent = label;
    title.title = label;
    image.alt = label;
    image.src = link.href;
    figure.scrollTo(0, 0);
    viewer.querySelector('[data-position]').textContent = (index + 1) + ' / ' + group.length;
    previous.disabled = index === 0;
    next.disabled = index === group.length - 1;
  }
  library.addEventListener('click', event => {
    const link = event.target.closest('[data-asset-open]');
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !viewer.showModal) return;
    event.preventDefault();
    group = [...link.parentElement.querySelectorAll('[data-asset-open]')];
    showActualSize(false);
    display(group.indexOf(link));
    viewer.showModal();
  });
  previous.addEventListener('click', () => display(position - 1));
  next.addEventListener('click', () => display(position + 1));
  original.addEventListener('click', () => showActualSize(!viewer.hasAttribute('data-actual-size')));
  viewer.querySelector('[data-close]').addEventListener('click', () => viewer.close());
  viewer.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      display(position + (event.key === 'ArrowLeft' ? -1 : 1));
    }
  });
  viewer.addEventListener('close', () => {
    image.removeAttribute('src');
    group = [];
  });
  library.setAttribute('data-enhanced', '');
  const interval = Number(library.dataset.syncMs);
  if (!Number.isSafeInteger(interval) || interval <= 0) return;
  const notice = library.querySelector('[data-asset-notice]');
  const address = new URL(location.href);
  address.searchParams.set('part', 'asset-library');
  let pending = null;
  let busy = false;
  let timer;
  let galleryMarkup = gallery.innerHTML;
  let categoryMarkup = categories.innerHTML;

  function showNotice(message) {
    if (notice.textContent !== message) notice.textContent = message;
    notice.hidden = !message;
  }

  const scrollAnchorSelector = '[data-asset-open], .asset-copy';

  function findScrollAnchor(rows) {
    if (window.scrollY === 0) return null;
    for (const row of rows) {
      if (row.hidden) continue;
      for (const [index, element] of [...row.querySelectorAll(scrollAnchorSelector)].entries()) {
        const bounds = element.getBoundingClientRect();
        if (bounds.height > 0 && bounds.bottom > 0 && bounds.top < window.innerHeight) {
          return {id: row.dataset.assetRow, index, href: element.getAttribute('href'), top: bounds.top};
        }
      }
    }
    return null;
  }

  function restoreScrollAnchor(anchor) {
    const row = groups.flatMap(group => group.rows).find(row => row.element.dataset.assetRow === anchor.id)?.element;
    if (!row || row.hidden) return;
    const targets = [...row.querySelectorAll(scrollAnchorSelector)];
    const matchingLink = anchor.href && targets.find(element => element.getAttribute('href') === anchor.href);
    const target = matchingLink || targets[anchor.index] || targets[0];
    if (target) window.scrollBy(0, target.getBoundingClientRect().top - anchor.top);
  }

  function applyPending() {
    if (!pending || document.hidden || viewer.open) return;
    const updated = pending;
    pending = null;
    const nextGallery = updated.querySelector('[data-asset-groups]');
    const nextCategories = updated.querySelector('[data-asset-categories]');
    const nextGalleryMarkup = nextGallery.innerHTML;
    const nextCategoryMarkup = nextCategories.innerHTML;
    const galleryChanged = nextGalleryMarkup !== galleryMarkup;
    const categoriesChanged = nextCategoryMarkup !== categoryMarkup;

    const focused = document.activeElement;
    const focusedLink = focused?.closest('[data-asset-open]');
    const focusedCategory = focused?.closest('[data-asset-category]');
    let anchor = null;
    if (galleryChanged) {
      const oldRows = groups.flatMap(group => group.rows).map(row => row.element);
      const prior = new Map(oldRows.map(row => [row.dataset.assetRow, row]));
      anchor = findScrollAnchor(oldRows);
      // Reuse unchanged cards to keep their loaded previews and keyboard targets.
      for (const row of nextGallery.querySelectorAll('[data-asset-row]')) {
        const current = prior.get(row.dataset.assetRow);
        if (current?.dataset.assetTerms === row.dataset.assetTerms && current.innerHTML === row.innerHTML) row.replaceWith(current);
      }
      gallery.replaceChildren(...nextGallery.childNodes);
      galleryMarkup = nextGalleryMarkup;
      groups = readGroups();
    }
    if (categoriesChanged) {
      categories.replaceChildren(...nextCategories.childNodes);
      categoryMarkup = nextCategoryMarkup;
    }
    const nextPages = updated.querySelector('[data-asset-page]');
    if (pages.innerHTML !== nextPages.innerHTML) {
      const focusedPage = pages.contains(focused);
      pages.replaceChildren(...nextPages.childNodes);
      if (focusedPage && !pages.contains(focused)) (pages.querySelector('a') || search).focus({preventScroll:true});
    }
    const nextHeading = updated.querySelector('[data-asset-title]').textContent;
    if (heading.textContent !== nextHeading) heading.textContent = nextHeading;
    summary.dataset.imageLabel = updated.querySelector('[data-asset-summary]').dataset.imageLabel;
    activateCategory(category);
    if (categoriesChanged && focusedCategory) {
      const buttons = [...categories.querySelectorAll('[data-asset-category]')];
      const replacement = buttons.find(button => button.dataset.assetCategory === focusedCategory.dataset.assetCategory);
      (replacement || buttons[0]).focus({ preventScroll: true });
    }
    if (galleryChanged && focusedLink) {
      const replacement = [...gallery.querySelectorAll('[data-asset-open]')].find(link => !link.closest('[data-asset-row]').hidden && link.href === focusedLink.href);
      (replacement || search).focus({ preventScroll: true });
    }
    if (anchor) restoreScrollAnchor(anchor);
    showNotice(updated.querySelector('[data-asset-notice]').textContent);
  }

  async function refresh() {
    clearTimeout(timer);
    if (busy || document.hidden) return;
    busy = true;
    try {
      const response = await fetch(address, {credentials:'same-origin', mode:'same-origin', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(interval)});
      if (response.status === 401 || response.status === 403) { location.reload(); return; }
      if (!response.ok) throw Error('Asset catalog refresh failed');
      const template = document.createElement('template');
      template.innerHTML = await response.text();
      const fragment = template.content.querySelector('[data-asset-library][data-sync-ms]');
      const required = ['[data-asset-title]', '[data-asset-groups]', '[data-asset-notice]', '[data-asset-summary]', '[data-asset-page]', '[data-asset-categories] [data-asset-category=""]'];
      if (!fragment || required.some(selector => !fragment.querySelector(selector))) throw Error('Asset catalog fragment unavailable');
      pending = fragment;
      applyPending();
    } catch {
      pending = null;
      showNotice('资产库暂时无法同步，正在显示上次读取的记录。');
    } finally {
      busy = false;
      if (!document.hidden) timer = setTimeout(refresh, interval);
    }
  }
  viewer.addEventListener('close', applyPending);
  document.addEventListener('visibilitychange', () => {
    clearTimeout(timer);
    if (!document.hidden) void refresh();
  });
  if (!document.hidden) timer = setTimeout(refresh, interval);
})();
