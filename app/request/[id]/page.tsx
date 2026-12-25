import { CompactFigures } from "../../figures";
import { DealerView } from "./view";

export const metadata = {
  title: "Exit request", description: "Unlisted loan exit request.", robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function DealerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CompactFigures><DealerView id={id} key={id} /></CompactFigures>;
}
