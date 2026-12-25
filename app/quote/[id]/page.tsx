import { BorrowerQuote } from "./borrower";

export const metadata = { title: "Review quote" };

export default async function QuotePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (process.env.NODE_ENV === "development" && (id === "preview-direct" || id === "preview-direct-settled")) {
    const { ReviewSurface } = await import("../../local-review");
    return <ReviewSurface direct={id === "preview-direct" ? "ready" : "settled"} />;
  }
  if (process.env.NODE_ENV === "development" && (id === "preview-ready" || id === "preview-settled")) {
    const { Preview } = await import("./preview");
    return <Preview settled={id === "preview-settled"} />;
  }
  return <BorrowerQuote key={id} id={id} />;
}
