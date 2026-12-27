import { Suspense } from "react";
import { OrbitShelf } from "@/features/orbits/orbit-shelf";

export const metadata = { title: "Orbits" };

export default function Page() {
  return <Suspense><OrbitShelf /></Suspense>;
}
