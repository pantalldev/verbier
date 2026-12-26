export function shippingFor(country: string, subtotal: number, _postcode?: string): number {
  if (country === 'US') return subtotal >= 10000 ? 0 : 700;
  return 1900;
}
