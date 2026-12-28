// Blend V2.1 RFQ 15. Opening amounts come from SETTLEMENTS.csv and the two
// simulations from closes/15/comparison.json, before settlement at L6484338.
export const demo = {
  txHash: "1c7d64c16926b40926ec94e62b0488f967276efa250d7da4f9553c2783828134",
  opening: { collateral: "2992500000", debt: "1050000000" },
  ledger: 6484335,
  debt: "1050000329",
  offers: [
    {
      dealer: "GDANVCWJIOW5FXWGMTZL2TJPJUKZQ4ZMLDF3QNJOSGSZXKIZHJPYXRDZ",
      hash: "3ce8cdbd25845867629babe6ee52be663deb899ddaa6cb0e7bfd4d7dee6ea31e",
      payout: "2635500000", remaining: "357009022", maxFee: "637086", expiryLedger: 6484507,
    },
    {
      dealer: "GB647QWRAEQFRJ5F5NY622HE4EY4AT7XJOWR7VUJX3L4RAIP4QUVV4QJ",
      hash: "eaff24b91ea4aae02b2265823be11f5c24dcecce693644d6b53cd420e56473b3",
      payout: "2609250000", remaining: "383259022", maxFee: "637086", expiryLedger: 6484509,
    },
  ],
} as const;
