import type { PluginServerContext } from "@getpaseo/plugin/server";
import { contributeMemory } from "./server/plugin";

export default function contribute(server: PluginServerContext) {
  return contributeMemory(server);
}
