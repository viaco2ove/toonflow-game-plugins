/**
 * dungeonRuntime.ts —— 副本储存位的浏览器侧单例（把真实存储通道接进数据层）
 * ============================================================
 * 数据层在 convoyDungeon.ts（纯逻辑、不碰浏览器 API，便于单测）；
 * 本文件只做一件事：把宿主代理的 pluginData 通道注入进去，供 App.vue / 面板使用。
 *
 * 通道说明（见 toonflowJsApi.ts）：
 *   iframe → postMessage {type:"tf_plugin_data", reqId, op, dataKey, value}
 *   宿主   → POST /plugin/data → 回 postMessage {type:"tf_plugin_data_result", ...}
 */
import { toonflowJsApi } from "../toonflowJsApi";
import { createDungeonStore, type DungeonStorage } from "./convoyDungeon";

/** 真实存储通道（宿主代理的 pluginData） */
const pluginDataStorage: DungeonStorage = {
  get: (key) => toonflowJsApi.pluginData.get(key),
  set: (key, value) => toonflowJsApi.pluginData.set(key, value),
  remove: (key) => toonflowJsApi.pluginData.remove(key),
};

/** 副本储存位单例（面板与 App.vue 共用同一个实例 → 共用同一条索引写锁） */
export const dungeonStore = createDungeonStore(pluginDataStorage);

export type { DungeonStorage } from "./convoyDungeon";
