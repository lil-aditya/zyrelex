import { WarRoomApp } from "@/components/WarRoomApp";
import { listScenarios } from "@/lib/sim/scenarios";

export default function Home() {
  return <WarRoomApp scenarios={listScenarios()} />;
}
