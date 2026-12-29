import { type Address, type ContractFunctionReturnType, type Hex, type PublicClient } from "viem";
export declare const staticsWalletCreditAbi: readonly [{
    readonly name: "borrow";
    readonly type: "function";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }, {
        readonly type: "uint256";
        readonly name: "sharesIn";
    }, {
        readonly type: "address";
        readonly name: "receiver";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
    }, {
        readonly type: "uint256[]";
        readonly name: "principals";
    }];
}, {
    readonly name: "extend";
    readonly type: "function";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
    }, {
        readonly type: "bytes";
        readonly name: "packedGrossAmountsIn";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256[]";
        readonly name: "receivedAmounts";
    }];
}, {
    readonly name: "loan";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
    }];
    readonly outputs: readonly [{
        readonly type: "tuple";
        readonly components: readonly [{
            readonly type: "address";
            readonly name: "borrower";
        }, {
            readonly type: "uint256";
            readonly name: "basketId";
        }, {
            readonly type: "uint256";
            readonly name: "collateralShares";
        }, {
            readonly type: "uint256";
            readonly name: "feeShares";
        }, {
            readonly type: "uint256";
            readonly name: "debtShares";
        }, {
            readonly type: "uint256";
            readonly name: "penaltyShares";
        }, {
            readonly type: "uint40";
            readonly name: "maturity";
        }, {
            readonly type: "address[]";
            readonly name: "assets";
        }, {
            readonly type: "uint256[]";
            readonly name: "principals";
        }];
    }];
}, {
    readonly name: "outstandingPrincipal";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }, {
        readonly type: "address";
        readonly name: "asset";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256";
    }];
}, {
    readonly name: "quoteBorrow";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }, {
        readonly type: "uint256";
        readonly name: "sharesIn";
    }];
    readonly outputs: readonly [{
        readonly type: "tuple";
        readonly components: readonly [{
            readonly type: "uint256";
            readonly name: "feeShares";
        }, {
            readonly type: "uint256";
            readonly name: "collateralShares";
        }, {
            readonly type: "uint256";
            readonly name: "debtShares";
        }, {
            readonly type: "uint256";
            readonly name: "penaltyShares";
        }, {
            readonly type: "address[]";
            readonly name: "assets";
        }, {
            readonly type: "uint256[]";
            readonly name: "principals";
        }];
        readonly name: "result";
    }];
}, {
    readonly name: "quoteExtension";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
    }];
    readonly outputs: readonly [{
        readonly type: "address[]";
        readonly name: "assets";
    }, {
        readonly type: "uint256[]";
        readonly name: "requiredFees";
    }];
}, {
    readonly name: "quoteRecovery";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
    }];
    readonly outputs: readonly [{
        readonly type: "tuple";
        readonly components: readonly [{
            readonly type: "uint256";
            readonly name: "recoverableAt";
        }, {
            readonly type: "uint256";
            readonly name: "burnShares";
        }, {
            readonly type: "uint256";
            readonly name: "unlockedShares";
        }, {
            readonly type: "address[]";
            readonly name: "assets";
        }, {
            readonly type: "uint256[]";
            readonly name: "callerAmounts";
        }, {
            readonly type: "uint256[]";
            readonly name: "protocolAmounts";
        }];
        readonly name: "result";
    }];
}, {
    readonly name: "recover";
    readonly type: "function";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
    }];
    readonly outputs: readonly [];
}, {
    readonly name: "recoveryGracePeriod";
    readonly type: "function";
    readonly stateMutability: "pure";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly type: "uint256";
    }];
}, {
    readonly name: "repay";
    readonly type: "function";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
    }];
    readonly outputs: readonly [];
}, {
    readonly name: "LoanExtended";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
        readonly indexed: true;
    }, {
        readonly type: "uint40";
        readonly name: "maturity";
    }];
}, {
    readonly name: "LoanExtensionFeePaid";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "asset";
        readonly indexed: true;
    }, {
        readonly type: "uint256";
        readonly name: "requiredFee";
    }, {
        readonly type: "uint256";
        readonly name: "receivedFee";
    }];
}, {
    readonly name: "LoanImpairedPrincipalWrittenOff";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
        readonly indexed: true;
    }, {
        readonly type: "uint256";
        readonly name: "basketId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "asset";
        readonly indexed: true;
    }, {
        readonly type: "uint256";
        readonly name: "principal";
    }];
}, {
    readonly name: "LoanOriginated";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "borrower";
        readonly indexed: true;
    }, {
        readonly type: "uint256";
        readonly name: "basketId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "receiver";
    }, {
        readonly type: "uint256";
        readonly name: "sharesIn";
    }, {
        readonly type: "uint256";
        readonly name: "feeShares";
    }, {
        readonly type: "uint256";
        readonly name: "collateralShares";
    }, {
        readonly type: "uint256";
        readonly name: "debtShares";
    }, {
        readonly type: "uint256";
        readonly name: "penaltyShares";
    }, {
        readonly type: "uint40";
        readonly name: "maturity";
    }];
}, {
    readonly name: "LoanRecovered";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "borrower";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "caller";
        readonly indexed: true;
    }, {
        readonly type: "uint256";
        readonly name: "burnedShares";
    }, {
        readonly type: "uint256";
        readonly name: "unlockedShares";
    }];
}, {
    readonly name: "LoanRepaid";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "borrower";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "payer";
        readonly indexed: true;
    }];
}, {
    readonly name: "RecoveryPenaltyDistributed";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "asset";
        readonly indexed: true;
    }, {
        readonly type: "uint256";
        readonly name: "callerAmount";
    }, {
        readonly type: "uint256";
        readonly name: "callerReceived";
    }, {
        readonly type: "uint256";
        readonly name: "protocolAmount";
    }];
}, {
    readonly name: "borrowAndProvideLiquidity";
    readonly type: "function";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }, {
        readonly type: "uint256";
        readonly name: "sharesIn";
    }, {
        readonly type: "tuple[]";
        readonly components: readonly [{
            readonly type: "address";
            readonly name: "asset";
        }, {
            readonly type: "int24";
            readonly name: "tickLower";
        }, {
            readonly type: "int24";
            readonly name: "tickUpper";
        }, {
            readonly type: "uint256";
            readonly name: "liquidity";
        }, {
            readonly type: "uint256";
            readonly name: "amount0Max";
        }, {
            readonly type: "uint256";
            readonly name: "amount1Max";
        }, {
            readonly type: "uint256";
            readonly name: "deadline";
        }];
        readonly name: "pools";
    }, {
        readonly type: "address";
        readonly name: "lpRecipient";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
    }, {
        readonly type: "uint256[]";
        readonly name: "v4TokenIds";
    }];
}, {
    readonly name: "BorrowedLiquidityPositionMinted";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
        readonly indexed: true;
    }, {
        readonly type: "uint256";
        readonly name: "basketId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "asset";
        readonly indexed: true;
    }, {
        readonly type: "uint256";
        readonly name: "v4TokenId";
    }, {
        readonly type: "address";
        readonly name: "recipient";
    }, {
        readonly type: "uint256";
        readonly name: "liquidity";
    }, {
        readonly type: "uint256";
        readonly name: "spent0";
    }, {
        readonly type: "uint256";
        readonly name: "spent1";
    }, {
        readonly type: "uint256";
        readonly name: "refund0";
    }, {
        readonly type: "uint256";
        readonly name: "refund1";
    }];
}, {
    readonly name: "BorrowedLiquidityProvided";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "loanId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "borrower";
        readonly indexed: true;
    }, {
        readonly type: "uint256";
        readonly name: "basketId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "lpRecipient";
    }, {
        readonly type: "uint256";
        readonly name: "sharesIn";
    }, {
        readonly type: "uint256";
        readonly name: "basketSharesMinted";
    }, {
        readonly type: "uint256[]";
        readonly name: "v4TokenIds";
    }];
}];
export declare const staticsLendingErrorAbi: readonly [{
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
}];
export declare const staticsBasketHolderRewardsAbi: readonly [{
    readonly name: "basketHolderEarned";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }, {
        readonly type: "address";
        readonly name: "account";
    }, {
        readonly type: "address";
        readonly name: "asset";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256";
        readonly name: "amount";
    }];
}, {
    readonly name: "basketHolderRewardReserve";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }, {
        readonly type: "address";
        readonly name: "asset";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256";
        readonly name: "amount";
    }];
}, {
    readonly name: "basketHolderThirdPartyClaimsAllowed";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "address";
        readonly name: "account";
    }];
    readonly outputs: readonly [{
        readonly type: "bool";
    }];
}, {
    readonly name: "claimBasketHolderRewards";
    readonly type: "function";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }, {
        readonly type: "uint32";
        readonly name: "assetMask";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256[]";
        readonly name: "paid";
    }];
}, {
    readonly name: "InvalidBasketHolderRewardAssetMask";
    readonly type: "error";
    readonly inputs: readonly [{
        readonly type: "uint32";
        readonly name: "assetMask";
    }];
}, {
    readonly name: "claimBasketHolderRewardFor";
    readonly type: "function";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }, {
        readonly type: "address";
        readonly name: "account";
    }, {
        readonly type: "address";
        readonly name: "asset";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256";
        readonly name: "paid";
    }];
}, {
    readonly name: "claimForMany";
    readonly type: "function";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }, {
        readonly type: "address";
        readonly name: "asset";
    }, {
        readonly type: "address[]";
        readonly name: "accounts";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256";
        readonly name: "totalPaid";
    }];
}, {
    readonly name: "fundBasketHolderRewards";
    readonly type: "function";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }, {
        readonly type: "address";
        readonly name: "asset";
    }, {
        readonly type: "uint256";
        readonly name: "amount";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256";
        readonly name: "received";
    }];
}, {
    readonly name: "setBasketHolderThirdPartyClaimsAllowed";
    readonly type: "function";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "bool";
        readonly name: "allowed";
    }];
    readonly outputs: readonly [];
}, {
    readonly name: "syncBasketHolderRewardDust";
    readonly type: "function";
    readonly stateMutability: "nonpayable";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
    }, {
        readonly type: "address";
        readonly name: "asset";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256";
        readonly name: "amount";
    }];
}, {
    readonly name: "BasketHolderRewardClaimed";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "asset";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "account";
        readonly indexed: true;
    }, {
        readonly type: "uint256";
        readonly name: "amount";
    }];
}, {
    readonly name: "BasketHolderRewardDustRouted";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "asset";
        readonly indexed: true;
    }, {
        readonly type: "uint256";
        readonly name: "amount";
    }];
}, {
    readonly name: "BasketHolderRewardsFunded";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "basketId";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "asset";
        readonly indexed: true;
    }, {
        readonly type: "address";
        readonly name: "funder";
        readonly indexed: true;
    }, {
        readonly type: "uint256";
        readonly name: "amount";
    }];
}, {
    readonly name: "BasketHolderThirdPartyClaimsPreferenceSet";
    readonly type: "event";
    readonly inputs: readonly [{
        readonly type: "address";
        readonly name: "account";
        readonly indexed: true;
    }, {
        readonly type: "bool";
        readonly name: "allowed";
    }];
}];
export declare const staticsBasketSettlementAbi: readonly [{
    readonly name: "canAccrueBasketCurrencyRewards";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "bytes32";
        readonly name: "poolId";
    }, {
        readonly type: "address";
        readonly name: "asset";
    }, {
        readonly type: "uint256";
        readonly name: "amount";
    }];
    readonly outputs: readonly [{
        readonly type: "bool";
    }];
}];
export declare const staticsBasketRewardLedgerAbi: readonly [{
    readonly name: "basketToken";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly type: "address";
    }];
}, {
    readonly name: "canAccrueReserved";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "address";
        readonly name: "asset";
    }, {
        readonly type: "uint256";
        readonly name: "amount";
    }];
    readonly outputs: readonly [{
        readonly type: "bool";
    }];
}, {
    readonly name: "earned";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "address";
        readonly name: "account";
    }, {
        readonly type: "address";
        readonly name: "asset";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256";
    }];
}, {
    readonly name: "effectiveEligibleShares";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly type: "uint256";
    }];
}, {
    readonly name: "isExcluded";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "address";
        readonly name: "account";
    }];
    readonly outputs: readonly [{
        readonly type: "bool";
    }];
}, {
    readonly name: "isRewardAsset";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "address";
        readonly name: "asset";
    }];
    readonly outputs: readonly [{
        readonly type: "bool";
    }];
}, {
    readonly name: "poolManager";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly type: "address";
    }];
}, {
    readonly name: "protocol";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly type: "address";
    }];
}, {
    readonly name: "rewardTermsHash";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly type: "bytes32";
    }];
}, {
    readonly name: "treasuryDust";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "address";
        readonly name: "asset";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256";
    }];
}, {
    readonly name: "walletEligibility";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "address";
        readonly name: "account";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256";
        readonly name: "eligible";
    }, {
        readonly type: "uint256";
        readonly name: "pending";
    }, {
        readonly type: "uint40";
        readonly name: "pendingStart";
    }, {
        readonly type: "uint40";
        readonly name: "eligibleAt";
    }];
}];
export declare const staticsBasketWalletTokenAbi: readonly [{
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
}, {
    readonly name: "rewardLedger";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [];
    readonly outputs: readonly [{
        readonly type: "address";
    }];
}, {
    readonly name: "InsufficientSpendableBalance";
    readonly type: "error";
    readonly inputs: readonly [{
        readonly type: "address";
        readonly name: "account";
    }, {
        readonly type: "uint256";
        readonly name: "requested";
    }, {
        readonly type: "uint256";
        readonly name: "available";
    }];
}, {
    readonly name: "InvalidCreditLock";
    readonly type: "error";
    readonly inputs: readonly [{
        readonly type: "address";
        readonly name: "account";
    }, {
        readonly type: "uint256";
        readonly name: "lockedShares";
    }, {
        readonly type: "uint256";
        readonly name: "burnedShares";
    }];
}];
export type WalletLoanView = ContractFunctionReturnType<typeof staticsWalletCreditAbi, "view", "loan">;
export type LiquidityParams = Readonly<{
    asset: Address;
    tickLower: number;
    tickUpper: number;
    liquidity: bigint;
    amount0Max: bigint;
    amount1Max: bigint;
    deadline: bigint;
}>;
export declare const MAX_BASKET_HOLDER_CLAIM_BATCH = 20;
export declare function buildBorrowCall(basketId: bigint, sharesIn: bigint, receiver: Address): Hex;
export declare function buildBorrowAndProvideLiquidityCall(basketId: bigint, sharesIn: bigint, pools: readonly LiquidityParams[], lpRecipient: Address): Hex;
export declare function buildRepayCall(loanId: bigint): Hex;
export declare function buildExtendCall(loanId: bigint, grossAmountsIn: readonly bigint[]): Hex;
export declare function buildRecoverCall(loanId: bigint): Hex;
export declare function buildFundBasketHolderRewardsCall(basketId: bigint, asset: Address, amount: bigint): Hex;
/** Bit 0 selects the BasketToken, and bits 1 through N select constituents in order. */
export declare function buildBasketHolderRewardMask(positions: readonly number[], constituentCount: number): number;
/** The claim returns N+1 amounts in bit order, with zero for each unselected asset. */
export declare function buildClaimBasketHolderRewardsCall(basketId: bigint, assetMask: number, constituentCount: number): Hex;
export declare function buildClaimBasketHolderRewardForCall(basketId: bigint, account: Address, asset: Address): Hex;
export declare function buildClaimForManyBasketHolderRewardsCall(basketId: bigint, asset: Address, accounts: readonly Address[]): Hex;
export declare function buildSetBasketHolderThirdPartyClaimsAllowedCall(allowed: boolean): Hex;
/** Discover live wallet loans from the Diamond's indexed borrower events over a caller-selected block range. */
export declare function discoverWalletLoanIds(client: PublicClient, diamond: Address, borrower: Address, fromBlock: bigint, toBlock: bigint): Promise<bigint[]>;
export declare const staticsPositionPortfolioAbi: readonly [{
    readonly name: "positionPortfolioCounts";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "positionId";
    }];
    readonly outputs: readonly [{
        readonly type: "tuple";
        readonly components: readonly [{
            readonly type: "uint256";
            readonly name: "globalRewardAssetCount";
        }, {
            readonly type: "uint256";
            readonly name: "riskSeriesCount";
        }, {
            readonly type: "uint256";
            readonly name: "morphoMarketCount";
        }];
        readonly name: "counts";
    }];
}, {
    readonly name: "globalRewardAssetsOfPosition";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "positionId";
    }, {
        readonly type: "uint256";
        readonly name: "cursor";
    }, {
        readonly type: "uint256";
        readonly name: "limit";
    }];
    readonly outputs: readonly [{
        readonly type: "address[]";
        readonly name: "assets";
    }, {
        readonly type: "uint256";
        readonly name: "nextCursor";
    }];
}, {
    readonly name: "riskSeriesIdsOfPosition";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "positionId";
    }, {
        readonly type: "uint256";
        readonly name: "cursor";
    }, {
        readonly type: "uint256";
        readonly name: "limit";
    }];
    readonly outputs: readonly [{
        readonly type: "uint256[]";
        readonly name: "seriesIds";
    }, {
        readonly type: "uint256";
        readonly name: "nextCursor";
    }];
}, {
    readonly name: "morphoMarketIdsOfPosition";
    readonly type: "function";
    readonly stateMutability: "view";
    readonly inputs: readonly [{
        readonly type: "uint256";
        readonly name: "positionId";
    }, {
        readonly type: "uint256";
        readonly name: "cursor";
    }, {
        readonly type: "uint256";
        readonly name: "limit";
    }];
    readonly outputs: readonly [{
        readonly type: "bytes32[]";
        readonly name: "marketIds";
    }, {
        readonly type: "uint256";
        readonly name: "nextCursor";
    }];
}];
