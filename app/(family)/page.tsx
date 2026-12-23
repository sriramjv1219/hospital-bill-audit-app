// Start screen. A static shell only: the screen reads and writes through /api (no-store),
// so no bill data is ever in a prerendered page or prefetched output (FR2.10).
import { StartScreen } from "@/app/_skeleton/screens/StartScreen";

export default function StartPage() {
  return <StartScreen />;
}
