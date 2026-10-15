# 官网分组与中文数据核实

核实日期：2026-09-28。来源仅为 Polymarket 官方公开页面、官方前端请求及官方 SDK。

## 导航和最新

- https://polymarket.com/zh
- https://polymarket.com/zh/new
- https://polymarket.com/api/tags/filteredBySlug?tag=all&status=active&locale=zh
- https://gamma-api.polymarket.com/events/keyset

官网导航用 data-slot="nav-tab-item" 标识。按顺序读取事件发现分类，适配 sports/live → sports、mentions → mention-markets、pop-culture/art → art。组合、永续合约和突发属于不同页面，不作为普通事件分类。全量 /tags 是标签库，不等于官网一级分组。

最新页公开加载参数为 start_date:desc、active、recurrence=none；官方前端映射成 order=startDate、ascending=false、closed=false、exclude_tag_id=101757；未限定分类时额外排除 100639 和 102169。分页为 after_cursor，返回 next_cursor。周期 all 不筛周期，其余值传 recurrence。

## 中文

列表及详情传 locale=zh；事件详情也可使用 /events/slug/{slug}。官方翻译覆盖不完整，部分球队、人名、子市场问题和规则仍为英文，不能声称完整汉化或另造结算规则译文。

/search-v2 实测不会可靠本地化搜索结果，也无法可靠检索中文关键词。官网搜索框使用 POST https://polymarket.com/api/search-autocomplete，参数 query、locale；“比特币”实测得到相关中文事件。该入口当前最多 10 条建议，虽然返回 hasMore，但没有已证实的分页参数。本地终端明确说明限制，不假装翻页。英文关键词仍通过 /search-v2 分页，并从 /events/keyset 补全官方中文内容。

## 已授权 Session Key

- https://docs.polymarket.com/trading/session-keys
- https://docs.polymarket.com/trading/place-orders
- 当时核对的是 @polymarket/client 0.11.0 的已安装类型与实现。后端后来改用 Python 版官方 SDK polymarket-client，现为 0.13.0，对应的是 AsyncSecureClient。

createSecureClient({signer, wallet}) 可使用已授权的 Session Key；Builder/owner 权限是首次注册流程的要求，并非使用现有授权的必要配置。只允许 ClobAuth、Order、TypedDataSign 签名，禁止自动部署、授权或资金操作。Node 版把这个限制做在自己的签名器里；Python 版交给 polymarket-client，由它按钱包类型选择签名方式。
