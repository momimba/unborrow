import { CompactFigures } from "./figures";
import LedgerField from "./ledger-field";
import HeroSandbox from "./hero-sandbox";
import HowItWorks from "./how-it-works";
import QuoteDesk from "./quote-desk";
import Faq from "./faq";
import styles from "./home.module.css";

// Preload Home's existing block-display faces.
// next/font uses underscores for font filenames but preserves the asset hashes.
const heroFonts = [
  new URL("../fonts/Overused-Grotesk-main/OverusedGrotesk-Light.woff2", import.meta.url),
  new URL("../fonts/Overused-Grotesk-main/OverusedGrotesk-Regular.woff2", import.meta.url),
  new URL("../fonts/Overused-Grotesk-main/OverusedGrotesk-Medium.woff2", import.meta.url),
  new URL("../fonts/LTSuperiorMono/LTSuperiorMono-Regular.woff2", import.meta.url),
].map(font => font.pathname.replace("-", "_"));

export default function Home() {
  return <CompactFigures>
    <section id="overview" className={styles.hero} aria-labelledby="headline">
      {heroFonts.map(href =>
        <link key={href} rel="preload" href={href} as="font" type="font/woff2" crossOrigin="anonymous" />)}
      <div className={styles.pitch}>
        <h1 id="headline">Close your loan<br /> in one transaction.</h1>
        <p>A dealer covers your USDC debt for XLM from your collateral.</p>
        <div className={styles.heroActions}>
          <HeroSandbox />
          <HowItWorks />
        </div>
      </div>
      <LedgerField />
    </section>
    <QuoteDesk />
    <Faq />
  </CompactFigures>;
}
