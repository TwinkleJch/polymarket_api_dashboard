import { privateKey } from "@polymarket/client/viem";
import type { Signer } from "@polymarket/client";
import { TradingError } from "./domain.js";

/** 仅允许认证和订单签名，拒绝钱包部署、授权、转账所需的签名。 */
export function orderOnlySigner(base: Signer): Signer {
  const reject = async (): Promise<never> => {
    throw new TradingError(
      "请先在官网完成钱包部署和交易授权；终端仅支持订单签名",
    );
  };
  return {
    ...base,
    signMessage: reject,
    sendTransaction: reject,
    signTypedData: async (payload) => {
      const auth =
        payload.primaryType === "ClobAuth" &&
        payload.domain.name === "ClobAuthDomain";
      const order =
        (payload.primaryType === "Order" ||
          payload.primaryType === "TypedDataSign") &&
        Array.isArray(payload.types["Order"]);
      if (!auth && !order) return reject();
      return base.signTypedData(payload);
    },
  };
}

export function keySigner(key: string): Signer {
  return orderOnlySigner(privateKey(key));
}
