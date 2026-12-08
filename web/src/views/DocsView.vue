<script setup lang="ts">
import { ref } from "vue";

const SOURCES: Record<string, string> = {
  fees: "https://docs.polymarket.com/trading/fees",
  keys: "https://docs.polymarket.com/trading/wallets-auth",
  wallet: "https://docs.polymarket.com/trading/bridge/deposit",
  market: "https://docs.polymarket.com/trading/place-orders",
  limit: "https://docs.polymarket.com/trading/place-orders",
  records: "https://docs.polymarket.com/trading/wallet-activity",
  twap: "https://docs.polymarket.com/market-data/chainlink-twap",
};

const TABS = [
  ["fees", "手续费"],
  ["keys", "密钥"],
  ["wallet", "钱包"],
  ["market", "市价下单"],
  ["limit", "限价下单"],
  ["records", "记录"],
  ["twap", "TWAP"],
];

const current = ref("fees");
</script>

<template>
  <section class="view">
    <div class="page-heading">
      <div>
        <span class="eyebrow">使用说明</span>
        <h1>文档</h1>
      </div>
      <a :href="SOURCES[current]" target="_blank" rel="noopener noreferrer">官方文档 ↗</a>
    </div>
    <div class="sub-tabs" role="group" aria-label="文档章节">
      <button v-for="[key, label] in TABS" :key="key" type="button" :class="{ selected: current === key }" @click="current = key!">
        {{ label }}
      </button>
    </div>

    <div v-show="current === 'fees'">
      <section class="data-section">
        <h2>怎么算</h2>
        <p class="formula">手续费 = 股数 × 费率 × 成交价 × (1 − 成交价)</p>
        <p>
          费率只按市场类别定，不随价格变化。公式里随价格变化的是
          <b>成交价 × (1 − 成交价)</b>：30¢ 和 70¢ 的这个乘积相同，所以买同样的股数，两边扣的钱一样。
        </p>
        <p>只有吃单付费，挂单等别人来吃不收费。扣下的手续费每天按类别返还一部分给做市方。</p>
      </section>
      <section class="data-section">
        <h2>同样买 100 股，科技市场（费率 4%）</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>成交价</th>
                <th>花费</th>
                <th>手续费</th>
                <th>占花费</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>5¢</td><td>$5.00</td><td>$0.19</td><td>3.8%</td></tr>
              <tr><td>30¢</td><td>$30.00</td><td>$0.84</td><td>2.8%</td></tr>
              <tr><td>50¢</td><td>$50.00</td><td>$1.00</td><td>2.0%</td></tr>
              <tr><td>70¢</td><td>$70.00</td><td>$0.84</td><td>1.2%</td></tr>
              <tr><td>95¢</td><td>$95.00</td><td>$0.19</td><td>0.2%</td></tr>
            </tbody>
          </table>
        </div>
        <p class="inline-note">30¢ 和 70¢ 的手续费同为 $0.84，但 30¢ 只花了 $30，所以占花费的比例更高。</p>
      </section>
      <section class="data-section">
        <h2>各类市场的费率</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>类别</th>
                <th>吃单费率</th>
                <th>100 股在 50¢ 的手续费</th>
                <th>返还做市方</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>加密</td><td>7%</td><td>$1.75</td><td>20%</td></tr>
              <tr><td>体育、经济、文化、天气、其他</td><td>5%</td><td>$1.25</td><td>15% 或 25%</td></tr>
              <tr><td>金融、政治、提及、科技</td><td>4%</td><td>$1.00</td><td>25%</td></tr>
              <tr><td>地缘</td><td>0</td><td>$0.00</td><td>—</td></tr>
            </tbody>
          </table>
        </div>
        <p class="inline-note">单个市场以它自己的 feeSchedule.rate 为准，下单面板的「手续费」一行读的就是这个值。费率表来自官方文档，返还比例按文档所列类别。</p>
      </section>
    </div>

    <div v-show="current === 'keys'">
      <section class="data-section">
        <h2>先看钱包类型</h2>
        <p>邮箱登录本身不影响能不能下单，决定因素是钱包类型。本账户实测为旧版 Proxy Wallet，签名类型 1。</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>钱包</th><th>签名类型</th><th>资金地址</th><th>谁签名</th></tr>
            </thead>
            <tbody>
              <tr><td>Deposit Wallet</td><td>3</td><td>Deposit Wallet</td><td>Deposit Wallet</td></tr>
              <tr><td>Proxy Wallet（旧邮箱）</td><td>1</td><td>Proxy Wallet</td><td>账户 signer</td></tr>
              <tr><td>Safe Wallet</td><td>2</td><td>Safe Wallet</td><td>外部 signer</td></tr>
              <tr><td>EOA</td><td>0</td><td>EOA</td><td>EOA 自己</td></tr>
            </tbody>
          </table>
        </div>
      </section>
      <section class="data-section">
        <h2>下单实际需要的密钥</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>材料</th><th>存在哪</th><th>用途</th></tr>
            </thead>
            <tbody>
              <tr><td>签名私钥</td><td>.env.trading</td><td>给订单签名。本账户用 Magic 取回的邮箱钱包私钥</td></tr>
              <tr><td>Builder 三项</td><td>.env.trading</td><td>鉴权 Builder 请求，不能代替订单签名</td></tr>
              <tr><td>CLOB L2 凭证</td><td>程序派生</td><td>提交订单时的请求签名，由签名器生成</td></tr>
            </tbody>
          </table>
        </div>
        <p class="inline-note">Relayer API Key 只用于免 gas 的链上操作，不能当作订单签名。邮箱、密码、登录 Cookie 也不能下单。</p>
      </section>
      <section class="data-section">
        <h2>怎么拿到</h2>
        <p>邮箱账户的私钥可以用同一个邮箱从 Magic 的私钥显现页取回，取回后直接签单，不需要申请 Session Key。</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>步骤</th><th>做什么</th></tr>
            </thead>
            <tbody>
              <tr><td>1</td><td>确认账户是旧版 Proxy Wallet（walletType=1）。只有 Deposit Wallet 才需要 Session Key</td></tr>
              <tr><td>2</td><td>打开 <a href="https://reveal.magic.link/polymarket" target="_blank" rel="noopener noreferrer">reveal.magic.link/polymarket</a>，用登录 Polymarket 的同一个邮箱或 Google 账户登录</td></tr>
              <tr><td>3</td><td>页面显示 Magic Wallet Private Key，复制完整内容，要带 0x 前缀</td></tr>
              <tr><td>4</td><td>双击 configure-trading-key.bat，按提示只敲回车，脚本从剪贴板读取并写入 .env.trading</td></tr>
              <tr><td>5</td><td>账户设置点「检查并连接」，确认签名地址与 Proxy Wallet 对应、读得到余额</td></tr>
            </tbody>
          </table>
        </div>
        <p class="inline-note">依据是官方归档示例 <a href="https://github.com/Polymarket/magic-proxy-builder-example" target="_blank" rel="noopener noreferrer">magic-proxy-builder-example</a> 的 README。订单按 signature_type=1 签，maker 是 Proxy Wallet。</p>
      </section>
      <section class="data-section">
        <h2>这把私钥的边界</h2>
        <p>它等同于邮箱钱包的完整控制权，能签单也能提币，不是只能下单的 Session Key。泄露就等于账户失守。</p>
        <p class="inline-note">只写在本机 .env.trading 里，不要粘贴到页面、聊天或邮件。Builder 三项和 Relayer API Key 都不是这把私钥，也替代不了它。</p>
      </section>
    </div>

    <div v-show="current === 'wallet'">
      <section class="data-section">
        <h2>申请入金地址</h2>
        <p>向公开的 Bridge 申请一个收款地址。这一步不登录、不签名、不转账。</p>
        <p class="formula">POST https://bridge.polymarket.com/deposit</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>字段</th><th>位置</th><th>说明</th></tr>
            </thead>
            <tbody>
              <tr><td>address</td><td>请求体</td><td>你的 Polymarket 钱包地址</td></tr>
              <tr><td>X-Builder-Code</td><td>请求头</td><td>可选。不带也能成功</td></tr>
            </tbody>
          </table>
        </div>
        <p class="formula">{ "address": { "evm": "0x…", "svm": "…", "btc": "…", "tron": "…" } }</p>
        <p class="inline-note">本终端只使用返回里的 evm 地址，并只展示 BNB Smart Chain 的 USDT。</p>
      </section>
      <section class="data-section">
        <h2>支持的资产</h2>
        <p class="formula">GET https://bridge.polymarket.com/supported-assets</p>
        <p>返回每条链支持的代币、合约地址、小数位和最低入金金额。没有参数。</p>
      </section>
      <section class="data-section">
        <h2>到账状态</h2>
        <p class="formula">GET https://bridge.polymarket.com/status/{address}</p>
        <p>返回该地址的跨链转账及状态。到账后记为 Polygon 上的 pUSD。</p>
        <p class="inline-note">本终端对应 GET /api/deposit，它合并上面三个结果。出入金流水是 GET /api/transfers。两个接口都不签名、不广播。</p>
      </section>
    </div>

    <div v-show="current === 'market'">
      <section class="data-section">
        <h2>参数</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>字段</th><th>说明</th></tr>
            </thead>
            <tbody>
              <tr><td>tokenId</td><td>要交易的结果</td></tr>
              <tr><td>side</td><td>BUY 或 SELL</td></tr>
              <tr><td>quantity</td><td>买入按金额（含费上限），卖出按股数</td></tr>
              <tr><td>price</td><td>买入默认最高 99¢，卖出默认最低 1¢，可在下单面板修改</td></tr>
              <tr><td>timeInForce</td><td>FAK 能成多少成多少，FOK 必须全部成交</td></tr>
            </tbody>
          </table>
        </div>
        <p class="inline-note">成交价仍按盘口，保护价只是边界。盘口变动不会改掉这个值。</p>
      </section>
      <section class="data-section">
        <h2>先预览，再确认</h2>
        <p class="formula">POST /api/trading/preview</p>
        <p>服务端按保护价范围内的盘口估算成交量，并重新核对余额、可卖股数和授权。预览有效期为 30 秒。</p>
        <p class="formula">POST /api/trading/confirm</p>
        <p>沿用预览的参数签名并提交。两个请求都要带页面下发的 X-Terminal-Token。</p>
        <p class="inline-note">确认后若提示结果不明，点「查看提交结果」查询原订单。人工核对步骤见「记录」。</p>
      </section>
    </div>

    <div v-show="current === 'limit'">
      <section class="data-section">
        <h2>和市价的差别</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>字段</th><th>说明</th></tr>
            </thead>
            <tbody>
              <tr><td>price</td><td>委托价，不是价格保护</td></tr>
              <tr><td>quantity</td><td>股数。买入卖出都按股数</td></tr>
              <tr><td>timeInForce</td><td>GTC 一直有效，GTD 到指定时间</td></tr>
              <tr><td>expiration</td><td>仅 GTD 需要，Unix 秒</td></tr>
              <tr><td>postOnly</td><td>为真时只挂单，会立即成交则拒绝</td></tr>
            </tbody>
          </table>
        </div>
        <p class="inline-note">GTC 没有失效时间，列表里显示为「—」。限价单挂出后不占手续费，被吃掉才由对方付费。</p>
      </section>
      <section class="data-section">
        <h2>提交、查询、撤销</h2>
        <p>提交同样先过 POST /api/trading/preview，再由 POST /api/trading/confirm 签名提交。</p>
        <p class="formula">GET /api/trading/orders</p>
        <p>返回当前签名账户的未成交挂单，含价格、数量、已成交、下单时间和失效时间。</p>
        <p class="inline-note">市场标题由服务端按 conditionId 向 gamma 批量补齐，与持仓、成交流水同一套本地化；补不上时留空，界面显示「—」。</p>
        <p class="formula">POST /api/trading/cancel　　{ "ids": ["订单号"] }</p>
        <p class="inline-note">只能撤销本签名账户的挂单。官网或其他 Session Key 的挂单不会出现在这里。</p>
        <p class="formula">POST /api/trading/redeem</p>
        <p>在「持仓与挂单 → 已结算未赎回」点「全部赎回」并确认。服务端重新查询仍有价值的已结算持仓，同一市场的结果一并结清。每个市场一笔链上交易，逐笔等待确认。中途失败时会显示已完成的市场数和失败原因。</p>
      </section>
    </div>

    <div v-show="current === 'records'">
      <section class="data-section">
        <h2>可用余额与待核对订单</h2>
        <p>顶栏「可用」取自上次账户检查，已扣除当前签名账户买入挂单占用的现金。买入预览会重查可用现金，卖出预览会重查所选结果的可卖股数。</p>
        <p>下单面板显示「订单待核对」时会暂停预览。在「持仓与挂单」对照官网核实对应的挂单、成交和持仓，再逐笔点「我已核对这笔订单」。后来提交的新单有了结果，旧记录仍须单独核对。</p>
      </section>
      <section class="data-section">
        <h2>持仓</h2>
        <p class="formula">GET https://data-api.polymarket.com/v2/positions?user={地址}</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>参数</th><th>说明</th></tr>
            </thead>
            <tbody>
              <tr><td>user</td><td>钱包地址</td></tr>
              <tr><td>limit</td><td>持仓列表默认取 500 条，首页预览请求 8 条</td></tr>
              <tr><td>status</td><td>不传时同时返回持有中和已结算未赎回</td></tr>
            </tbody>
          </table>
        </div>
        <p class="inline-note">本终端的 GET /api/positions 会把已结算未赎回拆开，并按现价高于 0.5 标出仍有价值的。已结算未赎回列表里现价为 0 的不显示。</p>
      </section>
      <section class="data-section">
        <h2>账户活动</h2>
        <p class="formula">GET https://data-api.polymarket.com/v2/activity?user={地址}</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>参数</th><th>说明</th></tr>
            </thead>
            <tbody>
              <tr><td>type</td><td>TRADE、SPLIT、MERGE、REDEEM、REWARD、CONVERSION、YIELD</td></tr>
              <tr><td>cursor</td><td>下一页游标</td></tr>
              <tr><td>sortBy</td><td>TIMESTAMP、TOKENS 或 CASH</td></tr>
            </tbody>
          </table>
        </div>
        <p class="inline-note">默认不含充值和提现。账户页每页显示 20 条，并隐藏 YIELD。市场详情页可见时，每 10 秒读取账户最近 50 条活动，显示其中属于当前市场的非 YIELD 记录。</p>
      </section>
      <section class="data-section">
        <h2>成交流水</h2>
        <p class="formula">GET https://data-api.polymarket.com/v2/trades</p>
        <p>不带 user 时返回全市场成交；带 user 只返回该地址。终端对应 GET /api/trades，每次取 50 条，标题显示为「事件 · 结果」。</p>
      </section>
    </div>

    <div v-show="current === 'twap'">
      <section class="data-section">
        <h2>哪些市场用 TWAP</h2>
        <p>加密货币的涨跌市场用 Chainlink TWAP 结算，其余预测市场仍由 UMA 决议。</p>
        <p class="inline-note">官方价格流只提供固定 60 秒窗口。结算页没有写明每个周期用多长的窗口。</p>
      </section>
      <section class="data-section">
        <h2>怎么判输赢</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>价格</th><th>取自</th></tr>
            </thead>
            <tbody>
              <tr><td>基准价</td><td>窗口开始时的 TWAP</td></tr>
              <tr><td>结算价</td><td>窗口结束时的 TWAP</td></tr>
            </tbody>
          </table>
        </div>
        <p>结算价大于或等于基准价为涨，低于基准价为跌。两边用同一条价格流。</p>
        <p class="inline-note">Chainlink 不公开采样边界和缺失值的处理方式，不要自己复算这个价格。</p>
      </section>
      <section class="data-section">
        <h2>价格从哪读</h2>
        <p class="formula">wss://ws-live-v2.polymarket.com/ws　　主题 price.crypto.twap</p>
        <p>订阅前要用 CLOB 的 key、secret、passphrase 登录。返回的 windowSeconds 固定为 60，描述的是回看窗口，不是推送间隔。</p>
      </section>
    </div>
  </section>
</template>
