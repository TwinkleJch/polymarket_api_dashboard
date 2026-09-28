/**
 * 引导入口 —— 所有可执行入口的第一行都应该 import 这个。
 *
 * 集中处理那些「必须在其他事情之前发生」的初始化：
 *   - 代理配置（否则 Node 的 fetch 在挂代理的机器上全失败）
 *   - 环境变量加载
 *
 * 单独抽出来是因为顺序很重要：proxy 必须在任何模块抛出发起网络请求之前
 * 装好，而 ESM 的 import 是静态提升的，所以放在一个模块里由它统一处理，
 * 比在每个入口里小心翼翼地安排 import 顺序可靠。
 */

import './proxy.js';
import 'dotenv/config';

export { setupProxy, hasProxyConfigured, proxyDescription } from './proxy.js';
