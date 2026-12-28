export interface PageOptions {
  /** Add `data-pixelforge-node` attributes. */
  tagged?: boolean;
  /** Extra CSS, to seed defects. */
  css?: string;
  title?: string;
  /** Markup appended to the card. */
  extra?: string;
  omitDescription?: boolean;
  boldFont?: string;
  /** Markup inside the picture's box. */
  picture?: string;
}

/** The product card, built the way its design says. */
export function page({ tagged = false, css = '', title = 'Running shoe', extra = '', omitDescription = false, boldFont = 'inter-latin-700-normal', picture = '' }: PageOptions = {}): string {
  const id = (v: string) => (tagged ? ` data-pixelforge-node="${v}"` : '');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Card</title><style>
@font-face { font-family: Inter; font-weight: 400; src: url(/fonts/inter-latin-400-normal.woff2); }
@font-face { font-family: Inter; font-weight: 700; src: url(/fonts/${boldFont}.woff2); }
* { box-sizing: border-box; margin: 0; }
body { font-family: Inter; }
.card { position: relative; width: 360px; padding: 24px; display: flex; flex-direction: column; gap: 16px; background: #fff; overflow: hidden; }
.pic { height: 160px; border-radius: 12px; background: #D1D5DB; }
h2 { font-size: 20px; line-height: 28px; font-weight: 700; color: #111827; }
p { font-size: 14px; line-height: 20px; color: #6B7280; }
button { all: unset; box-sizing: border-box; display: flex; align-items: center; justify-content: center; height: 48px; padding: 12px 16px; border-radius: 8px; background: #2563EB; }
button span { flex: 1; text-align: center; font-size: 16px; line-height: 24px; font-weight: 700; color: #fff; }
.badge { position: absolute; left: 260px; top: 36px; width: 64px; height: 24px; border-radius: 12px; background: #DC2626; }
${css}</style>
<div class="card"${id('10:1')}><div class="pic"${id('10:2')}>${picture}</div><h2${id('10:3')}>${title}</h2>${omitDescription ? '' : `<p${id('10:4')}>Light, quick and made to last</p>`}
<button${id('10:5')}><span${id('I10:5;20:2')}>Add to cart</span></button><div class="badge"${id('10:7')}></div>${extra}</div></html>`;
}
