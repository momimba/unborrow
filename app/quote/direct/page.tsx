import { CompactFigures } from "../../figures";
import QuoteDesk from "../../quote-desk";

export const metadata = { title: "Direct quote" };

export default function DirectQuote() {
  return <CompactFigures><QuoteDesk standalone /></CompactFigures>;
}
