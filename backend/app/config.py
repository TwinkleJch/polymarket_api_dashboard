"""配置只从环境变量读取，密钥不写进代码。"""

import re
from functools import lru_cache
from pathlib import Path

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ADDRESS = re.compile(r"^0x[0-9a-fA-F]{40}$")
PRIVATE_KEY = re.compile(r"^0x[0-9a-fA-F]{64}$")

# 仓库根目录。用文件位置算，不依赖工作目录，也不依赖目录名。
ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(ROOT / ".env", ROOT / ".env.trading"),
        extra="ignore",
    )

    polymarket_wallet_address: str = ""
    polymarket_geocheck: bool = True
    polymarket_signer_private_key: str = ""
    polymarket_builder_api_key: str = ""
    polymarket_builder_secret: str = ""
    polymarket_builder_passphrase: str = ""
    polymarket_enable_trading: bool = False
    polymarket_https_proxy: str = ""
    # 充值时显示本地二维码的地址。留空则不显示二维码。只认本机 .env。
    polymarket_bnb_qr_address: str = ""
    host: str = "127.0.0.1"
    port: int = 3000

    gamma_url: str = "https://gamma-api.polymarket.com"
    clob_url: str = "https://clob.polymarket.com"
    data_url: str = "https://data-api.polymarket.com"
    bridge_url: str = "https://bridge.polymarket.com"
    market_ws_url: str = "wss://ws-subscriptions-clob.polymarket.com/ws/market"

    @field_validator("polymarket_wallet_address")
    @classmethod
    def check_wallet(cls, value: str) -> str:
        if value and not ADDRESS.fullmatch(value):
            raise ValueError("POLYMARKET_WALLET_ADDRESS 不是合法的 EVM 地址")
        return value

    @field_validator("polymarket_bnb_qr_address")
    @classmethod
    def check_qr_address(cls, value: str) -> str:
        if value and not ADDRESS.fullmatch(value):
            raise ValueError("POLYMARKET_BNB_QR_ADDRESS 不是合法的 EVM 地址")
        return value

    @field_validator("polymarket_signer_private_key")
    @classmethod
    def check_key(cls, value: str) -> str:
        if value and not PRIVATE_KEY.fullmatch(value):
            raise ValueError("POLYMARKET_SIGNER_PRIVATE_KEY 格式不对")
        return value

    @property
    def builder_configured(self) -> bool:
        provided = [
            self.polymarket_builder_api_key,
            self.polymarket_builder_secret,
            self.polymarket_builder_passphrase,
        ]
        count = sum(bool(item) for item in provided)
        if count not in (0, 3):
            raise ValueError("Builder 凭证必须三项一起填写或全部留空")
        return count == 3


@lru_cache
def get_settings() -> Settings:
    return Settings()


def clear_settings_cache() -> None:
    """清除配置缓存，强制下次调用重新读取环境变量。"""
    get_settings.cache_clear()
