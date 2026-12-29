import { endViewOf } from "@/units/family-ui/screens/start/startProbe";
import { StartScreen } from "@/units/family-ui/screens/start/StartScreen";

/*
 * M1, the start screen, and the ending views at `/` (family-ui W1; BR1.10; code-generation Step
 * 21). Rendered per request under the family layout. The only query an address may carry is the
 * ending flag (`?end=ended`, `discarded`, `discarded-deleting`, `done`, `done-deleting`), which
 * only chooses a fixed text; the screen reads no cookie and holds no data here.
 */
export default async function StartPage({ searchParams }: PageProps<"/">) {
  const { end } = await searchParams;
  return <StartScreen end={endViewOf(end)} />;
}
