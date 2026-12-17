/* The old line sparkline drew fake curves on zero data (audit D4). It is gone; this file only keeps
   the old import path compiling. Use MiniBars from "./ui" (or "./components/MiniBars"). */
import { MiniBars } from "./components/MiniBars";

export { MiniBars };

/** @deprecated use <MiniBars values labels color /> */
export function Spark({ values, labels, color }: { values: number[]; labels: string[]; color: string }) {
  const days = labels.map((l) => (l.length >= 10 ? new Date(l + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : l));
  return <MiniBars values={values} labels={days} color={color} />;
}
