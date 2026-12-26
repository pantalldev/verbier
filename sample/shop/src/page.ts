import type { Product } from './catalog.ts';
import { name, tagline } from './copy.ts';

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export const home = (products: Product[]) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name}</title>
<style>
  body { font: 17px/1.5 Georgia, serif; color: #26221c; background: #fbf9f4; max-width: 34rem; margin: 0 auto; padding: 1.25rem; }
  h1 { margin: 0; } h1 + p { margin: 0 0 .75rem; } h2 { font-size: 1.1rem; margin: 1.25rem 0 0; }
  ul { list-style: none; padding: 0; margin: 0; } li { display: flex; justify-content: space-between; padding: .4rem 0; border-bottom: 1px solid #e2dccf; }
  form { display: grid; grid-template-columns: 1fr 1fr; gap: .6rem .9rem; margin-top: .5rem; } button { grid-column: 1 / -1; justify-self: start; }
  label { display: block; } input, select, button { font: inherit; padding: .35rem .5rem; box-sizing: border-box; }
  input, select { width: 100%; border: 1px solid #a89f8d; background: #fff; color: inherit; } button { background: #234; color: #fff; border: 0; padding: .5rem 1rem; cursor: pointer; }
  output { display: block; margin-top: 1rem; } dl { display: grid; grid-template-columns: 1fr auto; gap: .2rem; margin: 0; } dd { margin: 0; text-align: right; }
</style>
<h1>${name}</h1>
<p>${tagline}</p>
<ul>${products.map((p) => `<li><span>${p.name}</span><span>${dollars(p.price)}</span></li>`).join('')}</ul>
<h2>Your order</h2>
<form>
  <label>Product <select name="sku">${products.map((p) => `<option value="${p.sku}">${p.name}</option>`).join('')}</select></label>
  <label>Quantity <input name="qty" type="number" min="1" max="20" value="1" required></label>
  <label>Country <select name="country"><option value="US">United States</option><option value="GB">United Kingdom</option><option value="DE">Germany</option></select></label>
  <label>Postcode <input name="postcode" autocomplete="off"></label>
  <button>See the price</button>
</form>
<output></output>
<script>
  const form = document.querySelector('form'), out = document.querySelector('output');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const { sku, qty, ...rest } = Object.fromEntries([...new FormData(form)].filter(([, v]) => v !== ''));
    const res = await fetch('/quote', { method: 'POST', body: JSON.stringify({ items: [{ sku, qty: Number(qty) }], ...rest }) });
    const quote = await res.json(), list = document.createElement('dl');
    if (!res.ok) return void (out.textContent = 'Sorry, something went wrong. Please try again later.');
    for (const [k, v] of Object.entries(quote)) {
      const [dt, dd] = [document.createElement('dt'), document.createElement('dd')];
      dt.textContent = k[0].toUpperCase() + k.slice(1);
      dd.textContent = '$' + (v / 100).toFixed(2);
      list.append(dt, dd);
    }
    out.replaceChildren(list);
  });
</script>
</html>
`;
