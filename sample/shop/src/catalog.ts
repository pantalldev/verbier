export type Product = { sku: string; name: string; price: number };

const products: Product[] = [
  { sku: 'mug', name: 'Enamel mug', price: 1400 },
  { sku: 'lamp', name: 'Desk lamp', price: 6800 },
  { sku: 'chair', name: 'Oak chair', price: 24500 },
  { sku: 'desk', name: 'Standing desk', price: 61900 },
];

export function all(): Product[] {
  return products;
}

export function find(sku: string): Product | undefined {
  for (let i = 0; i < products.length; i++) {
    if (products[i].sku === sku) return products[i];
  }
  return undefined;
}
