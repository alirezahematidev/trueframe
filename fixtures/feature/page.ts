export interface Item { title: string; price: string; old?: string; badge?: string; heart?: boolean }
export interface ListOptions { items?: Item[]; /** To seed mistakes. */ css?: string; /** Behind a button, as in a dialog. */ hidden?: boolean; /** Each tile in what apps put around one, a cell and a link, and more on the page than the list. */ wrapped?: boolean }
const PHOTO = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><rect width="60" height="60" fill="#7c9"/></svg>')}`;
/** Real things: other words, prices and pictures than in the design, and not all in the same state. */
export const ITEMS: Item[] = [
  { title: 'Lamp', price: '$ 12.50' },
  { title: 'Wooden chair with a woven seat, for the kitchen or the hall', price: '$ 149.00', old: '$ 210.00', badge: 'SALE', heart: true },
  { title: 'Plain table', price: '$ 1,310.00', heart: true },
];
/** The tiles on a page, built the way their design says. Vue's own notes on elements say which component drew them. */
export function list({ items = ITEMS, css = '', hidden = false, wrapped = false }: ListOptions = {}): string {
  const one = (i: Item) => `${wrapped ? '<li class="cell"><a class="go" href="#item"><div class="tile">' : '<li class="tile">'}<div class="photo"><img src="${PHOTO}" alt="">${i.badge ? `<span class="badge">${i.badge}</span>` : ''}${i.heart ? '<svg class="heart" viewBox="0 0 20 20"><path d="M10 17 3 9a4 4 0 0 1 7-5 4 4 0 0 1 7 5z"/></svg>' : ''}</div><p>${i.title}</p><div class="row"><b>${i.price}</b>${i.old ? `<s>${i.old}</s>` : ''}</div>${wrapped ? '</div></a></li>' : '</li>'}`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Search</title><style>
@font-face { font-family: Inter; font-weight: 400; src: url(/fonts/inter-latin-400-normal.woff2); }
@font-face { font-family: Inter; font-weight: 700; src: url(/fonts/inter-latin-700-normal.woff2); }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: Inter; background: #fff; }
header { position: fixed; inset: 0 0 auto; height: 60px; background: #eee; z-index: 2; }
ul[hidden] { display: none !important; } ul { display: flex; flex-wrap: wrap; gap: 10px; padding: 700px 10px 900px; list-style: none; }
.tile { width: 178px; padding-bottom: 16px; }
.cell { padding: 6px; background: #F3F4F6; } .cell .tile { background: #fff; } .go { display: block; color: inherit; text-decoration: none; }
.about { margin: 0 10px 40px; } .about h2 { font-size: 20px; line-height: 28px; } .about img { width: 100%; height: 120px; object-fit: cover; }
.photo { position: relative; } .photo img { display: block; width: 100%; aspect-ratio: 1; object-fit: cover; }
.badge { position: absolute; left: 8px; top: 8px; height: 16px; padding: 2px 8px; border-radius: 4px; background: #B91C1C; color: #fff; font: 700 10px/12px Inter; }
.heart { position: absolute; right: 8px; top: 8px; width: 20px; height: 20px; fill: #111827; }
p { margin: 8px 8px 0; font-size: 12px; line-height: 18px; color: #374151; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.row { display: flex; align-items: center; gap: 8px; margin: 8px 8px 0; } b { font-size: 14px; line-height: 20px; color: #111827; } s { font-size: 12px; line-height: 18px; color: #9CA3AF; }
${css}</style><header></header>${hidden ? '<button id="open" style="position:fixed;top:80px" onclick="document.querySelector(\'ul\').hidden = false">Open</button>' : ''}
<ul${hidden ? ' hidden' : ''}>${items.map(one).join('')}</ul>${wrapped ? `<section class="about"><h2>About these results</h2><p>Sorted by what people looked at most this week.</p><img src="${PHOTO}" alt=""></section>` : ''}<script>
for (const e of document.querySelectorAll('.tile')) e.__vueParentComponent = { type: { __name: 'ListingTile', __file: '/x/src/features/search/tile/ListingTile.tsx' }, subTree: { el: e }, props: { sale: !!e.querySelector('s') } };
</script></html>`;
}
