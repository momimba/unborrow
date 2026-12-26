type RankedOffer = { remaining: string; maxFee: string; tieBreaker: string };

// Rank executable offers in stroops. The fee comes from the wallet, so this
// comparison never changes the collateral left in Blend or assumes a refund.
export function compareTerms(a: RankedOffer, b: RankedOffer) {
  const feeA = BigInt(a.maxFee), feeB = BigInt(b.maxFee);
  const netA = BigInt(a.remaining) - feeA, netB = BigInt(b.remaining) - feeB;
  if (netA !== netB) return netA > netB ? -1 : 1;
  if (feeA !== feeB) return feeA < feeB ? -1 : 1;
  return a.tieBreaker < b.tieBreaker ? -1 : a.tieBreaker > b.tieBreaker ? 1 : 0;
}
