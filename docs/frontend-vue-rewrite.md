# 前端重写为 Vue 3

一次性把 `src/web` 从原生 JS 改成 Vue 3。后端不动，`/api` 路径、返回字段、WebSocket 消息都保持原样。重写期间旧页面继续可用，最后一次切换。

## 为什么是 Vue 3

页面是数据变了就整块重绘的写法，六十多个 `render*` 函数都在手动改 DOM。Vue 的模板加响应式数据直接替换这个模式。

性能不是选它的理由。订单簿、曲线、持仓、评论都在几百个节点以内，Vue 和 Svelte 的更新开销在这个体量上看不出差别。选 Vue 是因为资料、问答和浏览器调试插件更多，出问题好查。

## 目标结构

```
web/
  index.html
  package.json
  vite.config.ts
  src/
    main.ts
    App.vue
    router.ts
    api.ts
    styles.css
    types.ts
    format.ts
    stores/
      session.ts
      markets.ts
      detail.ts
      account.ts
      wallet.ts
    components/
      AppHeader.vue
      Toast.vue
      ConfirmDialog.vue
      DataTable.vue
      MarketCard.vue
      OutcomeList.vue
      PriceChart.vue
      OrderBook.vue
      OrderTicket.vue
      PositionCard.vue
      CommentList.vue
      DepositDialog.vue
      SettingsDialog.vue
    views/
      MarketsView.vue
      DetailView.vue
      AccountView.vue
      WalletView.vue
      TradesView.vue
      DocsView.vue
```

一个 store 管一块状态，一个 view 对应现在的一个 `section.view`，组件只放被两处以上用到的，或者本身就复杂的。只在一个页面里出现一次的块，直接写在那个 view 里，不为它单建文件。

## 构建

用 Vite，`@vitejs/plugin-vue`，TypeScript。开发时 Vite 自己的服务器把 `/api` 和 `/ws` 代理到 `127.0.0.1:3100`，前端改动热更新，不用重启后端。

生产构建输出到 `web/dist`。FastAPI 现在从 `src/web` 读单个文件，改成把 `web/dist` 整个目录作为静态目录挂出去，`/` 回 `index.html`。哈希路由不需要服务端做回退。

`src/web/app.js`、`index.html`、`style.css` 保留到切换完成。新代码在 `web/`，两套互不引用。

## 路由

继续用 hash，不改地址格式，现有的书签和刷新都有效。

| hash | 页面 |
|---|---|
| `#markets` | 市场列表，缺省页 |
| `#favorites` | 自选，复用市场列表那一页，只是数据来源不同 |
| `#event/<slug>?market=<id>&token=<tokenId>` | 事件详情 |
| `#trades` | 成交流水 |
| `#account` | 持仓与挂单 |
| `#wallet` | 钱包 |
| `#fees` | 文档 |

路由用 `vue-router` 的 hash 模式。slug 含中文和特殊字符，进出都走 `decodeURIComponent` / `encodeURIComponent`，解码失败显示「事件地址无效」，跟现在一样。

切换页面时滚回顶部。详情页里只换 market 或 token 参数时不滚动，因为还是同一个事件。

## 状态

现在所有状态都在一个 `state` 对象里。拆开后按谁的数据归谁：

`session` 放全局的、跟页面无关的：语言、主题、自选列表、CSRF 令牌、交易账户是否已连接、顶部的资产组合和现金、行情连接状态。语言沿用 `poly:locale`，主题沿用 `poly:theme:v2`，自选沿用 `poly:favorites`，这样重写完用户不用重新设置。注意主题键带 `:v2`，写成 `poly:theme` 会读不到已有的选择。

`markets` 放列表：当前分类、细分标签、排序、关键词、到期日、周期范围、已加载的事件、是否还有下一页。这些筛选条件沿用 `poly:browse:v2`。

`detail` 放打开的事件：事件数据、选中的市场、选中的 token、订单簿、价格历史、评论、详情页里那个市场的持仓和活动。离开详情页就清空，并退订行情。

`account` 放持仓、挂单、账户活动。持仓页和详情页都读它，详情页按 `conditionId` 过滤，不单独再请求。

`wallet` 放充值地址、支持的资产、到账记录。

组件里的临时状态留在组件里，不进 store。下单表单的价格、数量、有效期只在 `OrderTicket` 里；确认弹层的内容只在 `ConfirmDialog` 里。

## 数据获取

`api.ts` 接管现在的 `api()` 和 `post()`。GET 自动带 `locale`，POST 自动带 `X-Terminal-Token`。超时保持 GET 30 秒、写操作 50 秒。失败时抛出带 `message` 和 `code` 的错误，调用方决定显示在哪里。

列表类的加载用一个递增的序号。分类切换、搜索、翻页都会触发加载，后返回的请求如果序号旧了就丢弃，避免慢的旧请求覆盖新结果。现在的 `listGeneration`、`detailGeneration` 就是这个作用，换成 store 里的一个计数器。

下单、撤单之后刷新余额、挂单和账户活动，余额必须重新请求，不用缓存值。新成交的活动记录晚几秒才出现，保持现在的延迟再取一次。

提交前把预览 id 写进 `poly:pending-order`，确认返回后清除。页面刷新时如果这个键还在，就去查 `/api/trading/result`，把上次没确认的结果显示出来。这个键漏掉的话，超时或中途刷新会让一笔已经提交的单失去结果，用户只能自己去挂单和成交里对。

## 行情

一个模块管一条 WebSocket，连 `/ws/market`。断线后按现在的节奏重连，500 毫秒起、每次翻倍、最多 15 秒。

订阅的 token 由 `detail` 决定，同一时刻只有当前选中的那一个。消息进来后直接改 `detail` 里的订单簿，订单簿组件和顶部的连接状态都从这里读。

自动更新只改变化的那一档，不重建整张表，也不动滚动位置。价格历史的曲线不走 WebSocket，仍按区间单独请求。

## 组件边界

大部分 view 就是现在对应 `section` 的模板化。下面几个值得单独说，因为它们不是简单的搬。

`PriceChart` 继续用手写 SVG，不引入图表库。曲线、网格、坐标轴按现在的 `drawChart` 画，悬浮时按曲线实际边界算最近点，这段计算原样搬。用 Vue 只是把 SVG 写成模板、把悬浮状态变成响应式数据。

`OrderBook` 的每一档用价格做 key，这样行情更新时 Vue 复用没变的行，只改数字。

`CommentList` 是递归组件，回复渲染成同一个组件再缩进。译文和原文相同时只显示一行。评论按事件 id 取，同一事件重复进入不重新请求，译文缓存由服务端负责。

`OrderTicket` 把现在 `updateTicket`、`updateEstimate`、`previewOrder` 这几处分散的判断收成一个组件。价格保护、有效期随订单类型切换、只挂单开关，规则不变。预览后仍走 `ConfirmDialog` 二次确认。

`DataTable` 统一现在到处手写的 `table()`。空、加载中、失败三种状态都在这里处理，各页面不再各自拼。

`ConfirmDialog`、`DepositDialog`、`SettingsDialog` 用同一个弹层组件，标题栏右侧关闭，点击空白处关闭。

## 样式

`src/web/style.css` 原样移过来，不重写。配色继续用 CSS 变量，浅色深色靠 `data-theme` 切换，规则以 `docs/ui-prompt.md` 为准。

Vue 组件不加 `scoped` 样式。现在的选择器是按全局类名写的，改成 scoped 会让一批选择器失效。组件需要的新样式直接加在这份 CSS 里，用原来的变量。

## 明确不变的

- 后端接口一个都不改，也不为前端加新接口。
- 充值只申请收款地址和查询到账，不签名、不广播。
- 密钥只在 `.env` 和 `.env.trading`，前端不接触私钥。
- 不用 `polymarket.com/api/geoblock` 判断接口是否可用，它只作为前端的一个提示。
- 中文是默认语言，英文不翻译。尚未翻译的内容保留原文。

## 切换顺序

一次写完，但按这个顺序写，每一步都能在开发服务器里单独看。

1. 搭好 Vite、路由和 `AppHeader`，六个页面先是空的，确认导航和 hash 切换正常。
2. 市场列表，含分类、搜索、分页、自选。这一页接口最多，先把 `api.ts` 和加载序号用稳。
3. 详情页的事件、结果列表、价格曲线、订单簿，接上 WebSocket。
4. 下单、预览、确认、撤单。
5. 持仓与挂单、账户活动、成交流水。
6. 钱包和充值弹层。
7. 文档页、评论、账户设置。

全部完成后改 FastAPI 的静态目录指向 `web/dist`，用 `npm run build` 的产物跑一遍。核对 `docs/testing.md` 里的前端项：中英文切换、浅色深色、390 宽窄屏无横向溢出、下单前校验、刷新不重置滚动。确认无误后再删 `src/web` 里的旧文件。

出问题就改回静态目录，旧页面还在，可以立即退回。

## 风险

按现有代码核对过，不是泛泛的重写风险。严重程度按「会不会下错单、会不会丢钱」排。

### 下单状态机搬不完整

现在的下单不是一次请求。`preview` 拿到一个 id，确认弹层打开后才 `confirm`。确认前把 id 写进 `poly:pending-order`，返回后清除；页面中途刷新，`init` 会拿这个 id 去查 `/api/trading/result`。

超时、`order_unknown`、`worker_stopped`、`worker_unavailable` 这几种返回不视为失败，确认按钮改成「查看提交结果」，让用户再查一次，而不是重新下一单。

这段逻辑散在 `previewOrder`、`showOrderResult` 和 `init` 三处。重写时最容易漏的是刷新恢复这一步：漏了之后，一次超时加一次刷新，用户看不到这笔单的结果，只能自己到挂单和成交里对。更糟的是把超时当成失败再让用户点一次，可能重复提交。

`OrderTicket` 这一步要连同 `poly:pending-order` 一起搬，并单独验证：提交中刷新、提交超时、worker 不可用，三种都要回到「查看结果」而不是「再下一单」。

### 两个后端的静态文件都要改

FastAPI 在 `backend/app/main.py` 里用 `STATIC_FILES` 白名单只放行五个文件：`/`、`/app.js`、`/style.css`、`/deposit-bnb.png`、`/favicon.svg`，其余路径 404。Node 的 `src/server/index.ts` 有一份同样的白名单。

Vite 的产物是带哈希的 `assets/index-xxxx.js` 加若干 CSS，白名单一个都匹配不上，页面会是空白。

改法是把 `web/dist` 整个目录作为静态目录，而不是往白名单里加文件名。两处都要改，只改 FastAPI 的话，退回 Node 时页面是空的。`deposit-bnb.png` 和 `favicon.svg` 也要从 `src/web` 拷进 `web/`，否则构建后这两个地址 404。

回退同样两边都要改回。文档里写「改回静态目录即可」只覆盖了 FastAPI。

### 定时刷新是隐式行为

页面有三段 `setInterval`，不在任何点击事件里：

- 10 秒一次：成交页自动刷新；详情页和持仓页刷新挂单。
- 30 秒一次：有选中 token 时重取盘口和价格历史，详情页和持仓页重取账户，并刷新顶部资金。
- 5 分钟一次：市场页重取分类。

三个都在 `document.hidden` 时停。重写成组件后，这些刷新如果绑在组件的生命周期上，切到别的页面要确认定时器清掉，否则切走后还在请求。漏掉任何一个，表现为「挂着不动」，不会报错，所以要按页面逐项核对，而不是看控制台。

### 行情订阅的退订时机

`route` 里离开详情页会把 `state.token` 置空并重新 `subscribe()`，这是退订。同一时刻只订当前选中的那一个 token。

用 store 表达时，退订要放在路由离开的时候，不能放在组件卸载的时候碰运气。订着不退的后果是：切到别的页面后，订单簿的推送还在改已经不显示的数据；更实际的问题是服务端 `sockets` 里这个连接的订阅集合不缩小，上游继续推用不到的盘口。

### 详情页的滚动

切换页面时滚回顶部，但有一个例外：详情页里同一个事件只换 `market` 或 `token` 参数时不滚动。换事件（slug 变了）才滚动。

`vue-router` 的 `scrollBehavior` 默认按路由组件是否变化来判断，同一条详情路由只改参数时组件不重建，这个例外要手写。写错的话，点一下结果列表页面就跳到顶，盘口和曲线的位置都丢了。

### 样式选择器失效

`style.css` 里的选择器依赖现在 `index.html` 的结构和 id，比如 `#book`、`#chart`、`.view`、`[data-nav]`。组件化之后这些 id 不一定还在，对应的样式就静默失效，页面不报错但间距、隐藏、高亮都不对。

搬的时候按选择器对一遍，而不是假设「CSS 原样过来就生效」。`docs/ui-prompt.md` 的配色变量可以原样留，依赖具体 id 的规则要跟着结构改。

### 加载序号要按请求种类分

现在 `listGeneration`、`detailGeneration`、`historyGeneration` 是分开的计数器。搜索、翻页、切分类各自递增，返回时序号对不上就丢弃。

合成一个全局计数器会误伤：一次新的列表请求会把刚回来的价格历史丢掉。按请求种类各计各的，跟现在一致。

### 开发代理的来源校验

写接口有两道校验：`X-Terminal-Token`，以及 `Origin` 必须等于 `http://` 加 `Host`。WebSocket 同样查 `Origin`，对不上直接关连接。

Vite 开发服务器跑在另一个端口，浏览器的 `Origin` 是 Vite 的地址，`Host` 却是代理后的 `127.0.0.1:3100`，两者对不上，所有 POST 和 WebSocket 都会 403。只代理 `/api` 和 `/ws` 不够。

校验在 `Origin` 为空时放行，所以补救放在代理层而不是改后端：Vite 代理 `/api` 和 `/ws` 时把 `Origin` 重写成 `http://127.0.0.1:3100`。不改 `require_same_origin`，避免为了开发方便放宽本机的来源限制。

生产构建由 FastAPI 同一端口提供，不存在这个问题。

### 不在这次范围内

`POST /api/trading/connect` 和 `GET /api/trading/orders` 目前各有一个 500，前者是 `get_balance_allowance` 缺 `asset_type`，后者是客户端没有 `get_open_orders`。这是后端的问题，重写前端既不会修掉也不会加重。前端只是把错误信息显示出来，跟现在一样。

## 补救

每一项都是写代码之前就定好的做法，不是出了问题再想。顺序跟上面的风险对应。

### 下单先对拍再改写

`OrderTicket` 动手之前，先把现在的三条路径写成对照：

- 正常：`preview` 返回 id，写进 `poly:pending-order`，`confirm` 返回后清除，弹出结果。
- 超时或 `order_unknown`、`worker_stopped`、`worker_unavailable`：不清除这个键，确认按钮改成「查看提交结果」，再查 `/api/trading/result`，查到才清除。
- 刷新：`init` 发现键还在，查一次结果，查到就显示并清除，查不到就提示「有一次提交尚未确认，请先核对挂单和成交」。

新代码逐条对上这三条，少一条就不算写完。这个组件不和别的页面并行着写，因为它是唯一会动到真钱的部分。

### 静态文件改成挂目录，留旧白名单

两处都改，但都不删旧的。

FastAPI 把 `STATIC_FILES` 留着，前面加一条：请求的相对路径落在 `web/dist` 里就返回那个文件，`/` 回 `index.html`。路径先规范化再判断，必须仍在 `web/dist` 之内，拒绝 `..` 跳出目录。没命中的再走原来的白名单，这样 `web/dist` 不存在时旧页面照常可用。

Node 的 `src/server/index.ts` 同样处理，白名单留在后面当兜底。

`deposit-bnb.png` 和 `favicon.svg` 拷进 `web/`，让构建产物里有这两项。切换完成、确认不再回退之后，再删白名单和 `src/web`。

回退就是让 `web/dist` 不被挂上：改回只走白名单，或者把 `web/dist` 移走。两边一起改，不单改一边。

### 定时刷新集中在一处

三段间隔不散落到各个组件里，写一个 `usePolling`，入参是间隔、是否当前页面、刷新函数。页面隐藏时不触发，离开页面时停。

对账的方式：打开详情页等 30 秒，确认盘口和顶部资金在刷新；切到文档页再等 30 秒，确认请求停了。成交页、持仓页、市场页各做一次。请求停没停看网络面板，不看页面，因为页面本来就没变化。

### 退订跟路由走

订阅放在详情页的路由守卫里：进入或 token 变化时发送 `subscribe`，离开详情页时发送空的 `tokenIds`。不放在组件的卸载钩子里。

重连逻辑保持现在的：500 毫秒起、每次翻倍、最多 15 秒，连上后立刻补一次订阅。验证时切出详情页，看发出的消息是空订阅，而不是等组件卸载。

### 滚动写成显式规则

`scrollBehavior` 不靠默认。规则就两条：路径变了滚到顶；路径没变、只是 `market` 或 `token` 参数变了，保持原位。详情页里点另一个结果，页面不该跳。

### 样式按选择器迁移

先把 `style.css` 里用到 id 和属性选择器的规则列出来，每条标上在新结构里对应哪个元素。对得上的改成类名，对不上的删掉，不留着指望它生效。

配色变量、间距、`data-theme` 这些不依赖具体元素的原样留。改完用 390 宽看一遍每个页面，横向溢出是选择器失效最明显的症状。

### 加载序号按请求种类分

`markets`、`detail`、价格历史各自一个计数器，不合并。一次新的列表请求不应该让刚回来的价格历史作废。

写法上计数器跟着对应的 store，返回时比对的是自己那一个。

### 代理改写 Origin

`vite.config.ts` 里 `/api` 和 `/ws` 的代理把请求头 `Origin` 设成 `http://127.0.0.1:3100`。后端的 `require_same_origin` 不动。

验证：开发服务器里下一笔预览能拿到 id，行情连接的状态变成已连接。这两件都通了，说明来源校验没再拦。

### 什么情况退回

出现下面任何一条，就切回旧页面，不在新页面上继续改：

- 一笔真实提交查不到结果。
- 行情切出详情页后仍在推，或者切回来不更新。
- 某个页面在 390 宽出现横向溢出，且不是一两行样式能修的。

退回后旧页面可用，是因为白名单还在。所以白名单留到最后删，不提前清。

## 不做的

- 不引入 UI 组件库。现有样式已经够用，组件库会带进一套对不上的样式。
- 不引入图表库。曲线就一条线，手写 SVG 比适配一个库简单。
- 不上 TypeScript 以外的类型生成。接口字段少而稳定，手写 `types.ts` 即可，不值得加一套从后端生成类型的流程。
- 不做服务端渲染。页面只在本机用，没有首屏和 SEO 的需求。
