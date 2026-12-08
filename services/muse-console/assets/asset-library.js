/** Browse the records of the asset library: filter the page by typing, and open the images in a viewer. */
(() => {
  'use strict';
  const library = document.querySelector('[data-asset-library]');
  if (!library || library.hasAttribute('data-enhanced')) return;
  const search = library.querySelector('[data-asset-search]');
  const summary = library.querySelector('[data-asset-summary]');
  const empty = library.querySelector('[data-asset-empty]');
  const gallery = library.querySelector('[data-asset-groups]');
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

  function filterRows() {
    const query = search.value.trim().toLocaleLowerCase();
    let recordCount = 0;
    let imageCount = 0;
    for (const group of groups) {
      let matches = false;
      const active = true;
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
    empty.textContent = groups.length ? '没有匹配的资产记录' : '暂无资产记录';
    const countText = recordCount.toLocaleString('zh-CN') + ' 条记录 · ' + imageCount.toLocaleString('zh-CN') + ' 张' + summary.dataset.imageLabel;
    if (summary.textContent !== countText) summary.textContent = countText;
  }

  search.addEventListener('input', filterRows);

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
})();
