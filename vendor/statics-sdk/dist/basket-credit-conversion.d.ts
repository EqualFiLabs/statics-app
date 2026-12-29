import { type Address, type Hex, type PublicClient, type TransactionReceipt } from "viem";
import { type BasketConversionRequest, type BasketConversionRoute } from "./basket-conversion-shared.js";
export type BasketCreditConversionOperation = "borrow" | "repay" | "extend";
export declare const staticsBasketCreditConversionAbi: readonly [{
    readonly type: "function";
    readonly name: "borrowToQuote";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "bytes32";
        readonly name: "poolId";
    }, {
        readonly type: "uint256";
        readonly name: "sharesIn";
    }, {
        readonly name: "request";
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
    readonly outputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
    }, {
        readonly type: "uint256";
        readonly name: "quoteOut";
    }];
}, {
    readonly name: "repayWithQuote";
    readonly type: "function";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "bytes32";
        readonly name: "poolId";
    }, {
        readonly type: "uint256";
        readonly name: "loanId";
    }, {
        readonly name: "request";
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
    readonly outputs: readonly [{
        readonly type: "uint256";
        readonly name: "quoteIn";
    }];
}, {
    readonly name: "extendWithQuote";
    readonly type: "function";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "bytes32";
        readonly name: "poolId";
    }, {
        readonly type: "uint256";
        readonly name: "loanId";
    }, {
        readonly name: "request";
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
    readonly outputs: readonly [{
        readonly type: "uint256";
        readonly name: "quoteIn";
    }];
}, {
    readonly name: "LoanBorrowedToQuote";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
        readonly indexed: true;
    }, {
        readonly type: "bytes32";
        readonly name: "poolId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "borrower";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "quote";
    }, {
        readonly type: "uint256";
        readonly name: "quoteAmount";
    }];
}, {
    readonly name: "LoanRepaidWithQuote";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
        readonly indexed: true;
    }, {
        readonly type: "bytes32";
        readonly name: "poolId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "payer";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "quote";
    }, {
        readonly type: "uint256";
        readonly name: "quoteAmount";
    }];
}, {
    readonly name: "LoanExtendedWithQuote";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
        readonly indexed: true;
    }, {
        readonly type: "bytes32";
        readonly name: "poolId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "payer";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "quote";
    }, {
        readonly type: "uint256";
        readonly name: "quoteAmount";
    }];
}];
export declare const staticsBasketCreditConversionErrorAbi: readonly [{
    readonly name: "BasketNotFound";
    readonly type: "error";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }];
}, {
    readonly name: "LoanNotFound";
    readonly type: "error";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
    }];
}, {
    readonly name: "UnauthorizedBorrower";
    readonly type: "error";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
    }, {
        readonly type: "address";
        readonly name: "caller";
    }];
}, {
    readonly name: "InvalidReceiver";
    readonly type: "error";
    readonly inputs: readonly [];
}, {
    readonly name: "InvalidShares";
    readonly type: "error";
    readonly inputs: readonly [];
}, {
    readonly name: "ZeroPrincipal";
    readonly type: "error";
    readonly inputs: readonly [];
}, {
    readonly name: "ActionPaused";
    readonly type: "error";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "action";
    }];
}, {
    readonly name: "InsufficientVaultBalance";
    readonly type: "error";
    readonly inputs: readonly [{
        readonly type: "address";
        readonly name: "asset";
    }, {
        readonly type: "uint256";
        readonly name: "required";
    }, {
        readonly type: "uint256";
        readonly name: "available";
    }];
}, {
    readonly name: "LoanExpired";
    readonly type: "error";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
    }, {
        readonly type: "uint40";
        readonly name: "maturity";
    }];
}, {
    readonly name: "LoanNotRecoverable";
    readonly type: "error";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
    }, {
        readonly type: "uint256";
        readonly name: "recoverableAt";
    }];
}, {
    readonly name: "MaturityOverflow";
    readonly type: "error";
    readonly inputs: readonly [];
}, {
    readonly name: "InsufficientTransferReceived";
    readonly type: "error";
    readonly inputs: readonly [{
        readonly type: "address";
        readonly name: "asset";
    }, {
        readonly type: "uint256";
        readonly name: "required";
    }, {
        readonly type: "uint256";
        readonly name: "received";
    }];
}, {
    readonly name: "InvalidPackedAmounts";
    readonly type: "error";
    readonly inputs: readonly [];
}, {
    readonly name: "CreditMarketMismatch";
    readonly type: "error";
    readonly inputs: readonly [{
        readonly type: "bytes32";
        readonly name: "poolId";
    }, {
        readonly type: "uint256";
        readonly name: "loanBasketId";
    }, {
        readonly type: "uint256";
        readonly name: "marketBasketId";
    }];
}, {
    readonly name: "CreditConversionArrivalMismatch";
    readonly type: "error";
    readonly inputs: readonly [{
        readonly type: "address";
        readonly name: "asset";
    }];
}, {
    readonly name: "CreditConversionImpairmentChanged";
    readonly type: "error";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }];
}, {
    readonly name: "ConversionUnavailable";
    readonly type: "error";
    readonly inputs: readonly [];
}, {
    readonly name: "InvalidConversionPreset";
    readonly type: "error";
    readonly inputs: readonly [];
}, {
    readonly name: "InvalidConversionRoute";
    readonly type: "error";
    readonly inputs: readonly [];
}, {
    readonly name: "ConversionExpired";
    readonly type: "error";
    readonly inputs: readonly [];
}, {
    readonly name: "ConversionBound";
    readonly type: "error";
    readonly inputs: readonly [];
}, {
    readonly name: "InexactConversionTransfer";
    readonly type: "error";
    readonly inputs: readonly [];
}];
export declare function buildBorrowToQuoteCall(poolId: Hex, sharesIn: bigint, request: BasketConversionRequest): Hex;
export declare function buildRepayWithQuoteCall(poolId: Hex, loanId: bigint, request: BasketConversionRequest): Hex;
export declare function buildExtendWithQuoteCall(poolId: Hex, loanId: bigint, request: BasketConversionRequest): Hex;
export type BasketCreditConversionQuoteOptions = Readonly<{
    chainId: number;
    diamond: Address;
    quoter: Address;
    payer: Address;
    poolId: Hex;
    basketId: bigint;
    /** The USDG address from the trusted deployment configuration. */
    quote: Address;
    slippageBps: bigint;
    /** Ordered quote-to-constituent routes. Omit to read the onchain preset for this direction. */
    routes?: readonly BasketConversionRoute[];
    /** For preset quotes, optionally require the onchain preset to match a reviewed commitment. */
    expectedPresetHash?: Hex;
} & ({
    operation: "borrow";
    sharesIn: bigint;
} | {
    operation: "repay";
    loanId: bigint;
} | {
    operation: "extend";
    loanId: bigint;
})>;
/** Estimate the USDG receipt or cost at one block. Simulate the exact prepared call before submission. */
export declare function quoteBasketCreditConversion(client: PublicClient, options: BasketCreditConversionQuoteOptions): Promise<{
    chainId: number;
    blockNumber: bigint;
    timestamp: bigint;
    poolId: `0x${string}`;
    basketId: bigint;
    basketToken: `0x${string}`;
    quoteToken: `0x${string}`;
    payer: `0x${string}`;
    zap: `0x${string}`;
    quoteAmount: bigint;
    request: Readonly<{
        deadline: bigint;
        limit: bigint;
        routeLimits: Hex;
        expectedPresetHash: Hex;
        routes: readonly BasketConversionRoute[];
    }>;
    transaction: {
        to: `0x${string}`;
        data: `0x${string}`;
    };
    approval: {
        token: `0x${string}`;
        spender: `0x${string}`;
        allowance: bigint;
        requiredAllowance: bigint;
        transaction: {
            to: `0x${string}`;
            data: `0x${string}`;
        } | undefined;
    } | undefined;
    constituents: {
        asset: `0x${string}`;
        amount: bigint;
        impaired: boolean;
        quoteAmount: bigint;
        quoteLimit: bigint;
        route: Readonly<{
            currencies: readonly Address[];
            pools: readonly import("./index.js").V4PoolKey[];
            hookData: readonly Hex[];
        }>;
    }[];
    tradingCosts: {
        feeAmount: null;
        priceImpactBps: null;
    };
    operation: "borrow";
    sharesIn: bigint;
    borrowQuote: {
        assets: readonly `0x${string}`[];
        feeShares: bigint;
        collateralShares: bigint;
        debtShares: bigint;
        penaltyShares: bigint;
        principals: readonly bigint[];
    };
    walletShares: {
        locked: bigint;
        spendable: bigint;
    };
    borrower: `0x${string}`;
    loanId?: undefined;
    loan?: undefined;
    maturity?: undefined;
    nextMaturity?: undefined;
} | {
    chainId: number;
    blockNumber: bigint;
    timestamp: bigint;
    poolId: `0x${string}`;
    basketId: bigint;
    basketToken: `0x${string}`;
    quoteToken: `0x${string}`;
    payer: `0x${string}`;
    zap: `0x${string}`;
    quoteAmount: bigint;
    request: Readonly<{
        deadline: bigint;
        limit: bigint;
        routeLimits: Hex;
        expectedPresetHash: Hex;
        routes: readonly BasketConversionRoute[];
    }>;
    transaction: {
        to: `0x${string}`;
        data: `0x${string}`;
    };
    approval: {
        token: `0x${string}`;
        spender: `0x${string}`;
        allowance: bigint;
        requiredAllowance: bigint;
        transaction: {
            to: `0x${string}`;
            data: `0x${string}`;
        } | undefined;
    } | undefined;
    constituents: {
        asset: `0x${string}`;
        amount: bigint;
        impaired: boolean;
        quoteAmount: bigint;
        quoteLimit: bigint;
        route: Readonly<{
            currencies: readonly Address[];
            pools: readonly import("./index.js").V4PoolKey[];
            hookData: readonly Hex[];
        }>;
    }[];
    tradingCosts: {
        feeAmount: null;
        priceImpactBps: null;
    };
    operation: "repay";
    loanId: bigint;
    loan: {
        assets: readonly `0x${string}`[];
        basketId: bigint;
        feeShares: bigint;
        borrower: `0x${string}`;
        collateralShares: bigint;
        debtShares: bigint;
        penaltyShares: bigint;
        maturity: number;
        principals: readonly bigint[];
    };
    borrower: `0x${string}`;
    sharesIn?: undefined;
    borrowQuote?: undefined;
    walletShares?: undefined;
    maturity?: undefined;
    nextMaturity?: undefined;
} | {
    chainId: number;
    blockNumber: bigint;
    timestamp: bigint;
    poolId: `0x${string}`;
    basketId: bigint;
    basketToken: `0x${string}`;
    quoteToken: `0x${string}`;
    payer: `0x${string}`;
    zap: `0x${string}`;
    quoteAmount: bigint;
    request: Readonly<{
        deadline: bigint;
        limit: bigint;
        routeLimits: Hex;
        expectedPresetHash: Hex;
        routes: readonly BasketConversionRoute[];
    }>;
    transaction: {
        to: `0x${string}`;
        data: `0x${string}`;
    };
    approval: {
        token: `0x${string}`;
        spender: `0x${string}`;
        allowance: bigint;
        requiredAllowance: bigint;
        transaction: {
            to: `0x${string}`;
            data: `0x${string}`;
        } | undefined;
    } | undefined;
    constituents: {
        asset: `0x${string}`;
        amount: bigint;
        impaired: boolean;
        quoteAmount: bigint;
        quoteLimit: bigint;
        route: Readonly<{
            currencies: readonly Address[];
            pools: readonly import("./index.js").V4PoolKey[];
            hookData: readonly Hex[];
        }>;
    }[];
    tradingCosts: {
        feeAmount: null;
        priceImpactBps: null;
    };
    operation: "extend";
    loanId: bigint;
    loan: {
        assets: readonly `0x${string}`[];
        basketId: bigint;
        feeShares: bigint;
        borrower: `0x${string}`;
        collateralShares: bigint;
        debtShares: bigint;
        penaltyShares: bigint;
        maturity: number;
        principals: readonly bigint[];
    };
    maturity: bigint;
    nextMaturity: bigint;
    borrower: `0x${string}`;
    sharesIn?: undefined;
    borrowQuote?: undefined;
    walletShares?: undefined;
}>;
export type BasketCreditConversionQuote = Awaited<ReturnType<typeof quoteBasketCreditConversion>>;
/** Simulate the full prepared Diamond call from the payer after any approval and before submission. */
export declare function simulateBasketCreditConversionQuote(client: PublicClient, quote: BasketCreditConversionQuote): Promise<{
    loanId: bigint | undefined;
    quoteAmount: bigint;
}>;
/** Decode the exact prepared call's result when the caller runs its own transaction simulation. */
export declare function decodeBasketCreditConversionSimulationResult(data: Hex | undefined, quote: BasketCreditConversionQuote): {
    loanId: bigint | undefined;
    quoteAmount: bigint;
};
/** Verify a mined receipt against the prepared credit operation and return actual USDG settlement. */
export declare function validateBasketCreditConversionReceipt(receipt: Pick<TransactionReceipt, "status" | "logs">, quote: BasketCreditConversionQuote): {
    loanId: bigint;
    quoteAmount: bigint;
    maturity?: bigint;
};
