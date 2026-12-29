import { type Address, type Hex, type PublicClient } from "viem";
import type { V4PoolKey } from "./index.js";
export declare const key = "(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)";
export type BasketConversionRoute = Readonly<{
    currencies: readonly Address[];
    pools: readonly V4PoolKey[];
    hookData: readonly Hex[];
}>;
export type BasketConversionRequest = Readonly<{
    deadline: bigint;
    limit: bigint;
    routeLimits: Hex;
    expectedPresetHash: Hex;
    routes: readonly BasketConversionRoute[];
}>;
export declare const staticsBasketConversionAbi: readonly [{
    readonly name: "basketConversionConfiguration";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly type: "tuple";
        readonly components: readonly [{
            readonly type: "address";
            readonly name: "hook";
        }, {
            readonly type: "address";
            readonly name: "zap";
        }, {
            readonly type: "address";
            readonly name: "router";
        }, {
            readonly type: "address";
            readonly name: "poolManager";
        }];
    }];
}, {
    readonly name: "basketConversionMarket";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "bytes32";
        readonly name: "poolId";
    }];
    readonly outputs: readonly [{
        readonly type: "tuple";
        readonly components: readonly [{
            readonly type: "tuple";
            readonly components: readonly [{
                readonly type: "address";
                readonly name: "currency0";
            }, {
                readonly type: "address";
                readonly name: "currency1";
            }, {
                readonly type: "uint24";
                readonly name: "fee";
            }, {
                readonly type: "int24";
                readonly name: "tickSpacing";
            }, {
                readonly type: "address";
                readonly name: "hooks";
            }];
            readonly name: "key";
        }, {
            readonly type: "uint256";
            readonly name: "basketId";
        }, {
            readonly type: "address";
            readonly name: "basketToken";
        }, {
            readonly type: "address";
            readonly name: "quote";
        }, {
            readonly type: "bool";
            readonly name: "active";
        }];
    }];
}, {
    readonly name: "createBasketConversionMarket";
    readonly type: "function";
    readonly stateMutability: "payable";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }, {
        readonly type: "address";
        readonly name: "quote";
    }, {
        readonly type: "uint256";
        readonly name: "maximumCreationFee";
    }, {
        readonly type: "uint256";
        readonly name: "deadline";
    }];
    readonly outputs: readonly [{
        readonly type: "bytes32";
    }];
}, {
    readonly name: "decommissionBasketConversionMarket";
    readonly type: "function";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "bytes32";
        readonly name: "poolId";
    }];
    readonly outputs: readonly [];
}, {
    readonly name: "mintBasketConversion";
    readonly type: "function";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "bytes32";
        readonly name: "poolId";
    }, {
        readonly type: "uint256";
        readonly name: "shares";
    }, {
        readonly type: "address";
        readonly name: "receiver";
    }, {
        readonly type: "uint256[]";
        readonly name: "expected";
    }];
    readonly outputs: readonly [];
}, {
    readonly name: "prefundBasketConversion";
    readonly type: "function";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "bytes32";
        readonly name: "poolId";
    }, {
        readonly type: "address";
        readonly name: "payer";
    }, {
        readonly type: "uint256";
        readonly name: "amount";
    }];
    readonly outputs: readonly [];
}, {
    readonly name: "BasketConversionMarketCreated";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "bytes32";
        readonly name: "poolId";
        readonly indexed: true;
    }, {
        readonly type: "uint256";
        readonly name: "basketId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "quote";
        readonly indexed: true;
    }];
}, {
    readonly name: "BasketConversionMarketDecommissioned";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "bytes32";
        readonly name: "poolId";
        readonly indexed: true;
    }];
}];
export declare const requestParameter: {
    readonly name: "r";
    readonly type: "tuple";
    readonly components: readonly [{
        readonly type: "uint256";
        readonly name: "deadline";
    }, {
        readonly type: "uint256";
        readonly name: "limit";
    }, {
        readonly type: "bytes";
        readonly name: "routeLimits";
    }, {
        readonly type: "bytes32";
        readonly name: "expectedPresetHash";
    }, {
        readonly name: "routes";
        readonly type: "tuple[]";
        readonly components: readonly [{
            readonly name: "currencies";
            readonly type: "address[]";
        }, {
            readonly name: "pools";
            readonly type: "tuple[]";
            readonly components: readonly [{
                readonly type: "address";
                readonly name: "currency0";
            }, {
                readonly type: "address";
                readonly name: "currency1";
            }, {
                readonly type: "uint24";
                readonly name: "fee";
            }, {
                readonly type: "int24";
                readonly name: "tickSpacing";
            }, {
                readonly type: "address";
                readonly name: "hooks";
            }];
        }, {
            readonly name: "hookData";
            readonly type: "bytes[]";
        }];
    }];
};
export declare const requestParameters: readonly [{
    readonly name: "r";
    readonly type: "tuple";
    readonly components: readonly [{
        readonly type: "uint256";
        readonly name: "deadline";
    }, {
        readonly type: "uint256";
        readonly name: "limit";
    }, {
        readonly type: "bytes";
        readonly name: "routeLimits";
    }, {
        readonly type: "bytes32";
        readonly name: "expectedPresetHash";
    }, {
        readonly name: "routes";
        readonly type: "tuple[]";
        readonly components: readonly [{
            readonly name: "currencies";
            readonly type: "address[]";
        }, {
            readonly name: "pools";
            readonly type: "tuple[]";
            readonly components: readonly [{
                readonly type: "address";
                readonly name: "currency0";
            }, {
                readonly type: "address";
                readonly name: "currency1";
            }, {
                readonly type: "uint24";
                readonly name: "fee";
            }, {
                readonly type: "int24";
                readonly name: "tickSpacing";
            }, {
                readonly type: "address";
                readonly name: "hooks";
            }];
        }, {
            readonly name: "hookData";
            readonly type: "bytes[]";
        }];
    }];
}];
export declare function conversionPoolId(pool: V4PoolKey): Hex;
export declare function same(left: Address, right: Address): boolean;
export declare function validateShareAmount(shares: bigint): void;
export declare function uint(value: bigint, label: string): void;
/** Bounds include existing basket charges and underlying swaps; no outer conversion fee is added. */
export declare function validateBasketConversionRequest(r: BasketConversionRequest): void;
export declare function validateConversionRequest(r: BasketConversionRequest, allowSkippedRoutes: boolean): void;
export declare function isByteString(value: Hex): boolean;
/** Matches the hash emitted by BasketConversionPresetSet for a nonempty preset. */
export declare function hashBasketConversionRoutes(paths: readonly BasketConversionRoute[]): Hex;
/** Hook modes are exact basket output when buying and exact basket input when selling. */
export declare function encodeBasketConversionRequest(r: BasketConversionRequest): Hex;
export declare const basketQuoteAbi: readonly [{
    readonly name: "basket";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }];
    readonly outputs: readonly [{
        readonly type: "tuple";
        readonly components: readonly [{
            readonly type: "address";
            readonly name: "token";
        }, {
            readonly type: "address";
            readonly name: "creator";
        }, {
            readonly type: "uint8";
            readonly name: "status";
        }, {
            readonly type: "address[]";
            readonly name: "assets";
        }, {
            readonly type: "uint256[]";
            readonly name: "bundleAmounts";
        }, {
            readonly type: "tuple[]";
            readonly components: readonly [{
                readonly type: "uint256";
                readonly name: "minActionShares";
            }, {
                readonly type: "uint256";
                readonly name: "feeShares";
            }];
            readonly name: "mintFeeTiers";
        }, {
            readonly type: "tuple[]";
            readonly components: readonly [{
                readonly type: "uint256";
                readonly name: "minActionShares";
            }, {
                readonly type: "uint256";
                readonly name: "feeShares";
            }];
            readonly name: "redemptionFeeTiers";
        }, {
            readonly type: "uint16";
            readonly name: "flashFeeBps";
        }, {
            readonly type: "uint16";
            readonly name: "originationFeeBps";
        }, {
            readonly type: "uint16";
            readonly name: "extensionFeeBps";
        }, {
            readonly type: "uint16";
            readonly name: "ltvBps";
        }, {
            readonly type: "uint16";
            readonly name: "recoveryPenaltyBps";
        }, {
            readonly type: "uint40";
            readonly name: "loanDuration";
        }];
        readonly name: "result";
    }];
}, {
    readonly name: "quoteMint";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }, {
        readonly type: "uint256";
        readonly name: "shares";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256[]";
    }];
}, {
    readonly name: "quoteRedeem";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }, {
        readonly type: "uint256";
        readonly name: "shares";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256[]";
    }];
}, {
    readonly name: "protocolPoolSwapsBlocked";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "bytes32";
        readonly name: "poolId";
    }];
    readonly outputs: readonly [{
        readonly type: "bool";
    }];
}, {
    readonly name: "isBasketToken";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "address";
        readonly name: "token";
    }];
    readonly outputs: readonly [{
        readonly type: "bool";
    }];
}];
export type ConversionMarketIdentity = {
    chainId: number;
    poolId: Hex;
    quote: Address;
    basketId?: bigint;
};
export type ConversionMode = "buy" | "sell";
export declare function loadConversionMarket(client: PublicClient, diamond: Address, identity: ConversionMarketIdentity, repayment?: boolean): Promise<{
    blockNumber: bigint;
    timestamp: bigint;
    market: {
        key: {
            currency0: `0x${string}`;
            currency1: `0x${string}`;
            fee: number;
            tickSpacing: number;
            hooks: `0x${string}`;
        };
        basketId: bigint;
        basketToken: `0x${string}`;
        quote: `0x${string}`;
        active: boolean;
    };
    configuration: {
        hook: `0x${string}`;
        zap: `0x${string}`;
        router: `0x${string}`;
        poolManager: `0x${string}`;
    };
    basket: {
        assets: readonly `0x${string}`[];
        creator: `0x${string}`;
        token: `0x${string}`;
        status: number;
        bundleAmounts: readonly bigint[];
        mintFeeTiers: readonly {
            minActionShares: bigint;
            feeShares: bigint;
        }[];
        redemptionFeeTiers: readonly {
            minActionShares: bigint;
            feeShares: bigint;
        }[];
        flashFeeBps: number;
        originationFeeBps: number;
        extensionFeeBps: number;
        ltvBps: number;
        recoveryPenaltyBps: number;
        loanDuration: number;
    };
}>;
export declare function copyRoutes(paths: readonly BasketConversionRoute[]): BasketConversionRoute[];
export declare function validateConstituentRoutes(routes: readonly BasketConversionRoute[], assets: readonly Address[], quote: Address, hook: Address, impairedAssets?: readonly boolean[]): void;
export declare function requireSupportedRouteCurrencies(client: PublicClient, diamond: Address, routes: readonly BasketConversionRoute[], blockNumber: bigint): Promise<void>;
export declare function validateSlippage(slippageBps: bigint): void;
export declare function quoteConversionLegs(client: PublicClient, quoter: Address, mode: ConversionMode, routes: readonly BasketConversionRoute[], amounts: readonly bigint[], blockNumber: bigint): Promise<bigint[]>;
export declare function buildQuotedRequest(routes: readonly BasketConversionRoute[], legs: readonly bigint[], mode: ConversionMode, slippageBps: bigint, timestamp: bigint, expectedPresetHash?: Hex, allowZero?: boolean): {
    total: bigint;
    request: Readonly<{
        deadline: bigint;
        limit: bigint;
        routeLimits: Hex;
        expectedPresetHash: Hex;
        routes: readonly BasketConversionRoute[];
    }>;
    quoteLimits: bigint[];
};
export declare const staticsBasketWalletBalanceAbi: readonly [{
    readonly name: "lockedBalanceOf";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "address";
        readonly name: "wallet";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256";
    }];
}, {
    readonly name: "spendableBalanceOf";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "address";
        readonly name: "wallet";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256";
    }];
}];
export declare function readWalletShares(client: PublicClient, token: Address, payer: Address, blockNumber: bigint): Promise<{
    locked: bigint;
    spendable: bigint;
}>;
