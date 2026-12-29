import { decodeAbiParameters, encodeFunctionData, erc20Abi, parseAbi, parseAbiParameters, zeroAddress, zeroHash, } from "viem";
import { basketQuoteAbi, buildQuotedRequest, conversionPoolId, copyRoutes, encodeBasketConversionRequest, hashBasketConversionRoutes, isByteString, key, loadConversionMarket, quoteConversionLegs, readWalletShares, requestParameter, requestParameters, requireSupportedRouteCurrencies, same, staticsBasketConversionAbi, uint, validateBasketConversionRequest, validateConstituentRoutes, validateShareAmount, validateSlippage, } from "./basket-conversion-shared.js";
export { encodeBasketConversionRequest, hashBasketConversionRoutes, staticsBasketConversionAbi, staticsBasketWalletBalanceAbi, validateBasketConversionRequest, } from "./basket-conversion-shared.js";
const step = `(${key} key,(bool zeroForOne,int256 amountSpecified,uint160 sqrtPriceLimitX96) params,bytes data)`;
const bounds = "(uint256 maxQuoteIn,uint256 minQuoteOut,uint256 minBasketOut,uint256 deadline)";
export const staticsBasketConversionErrorAbi = parseAbi([
    "error InvalidPackedAmounts()",
    "error InvalidConversionPreset()",
]);
const zapFunction = {
    type: "function", stateMutability: "nonpayable",
    inputs: [...parseAbiParameters("bytes32 poolId,uint256 shares,address receiver"), requestParameter],
    outputs: [{ type: "uint256" }],
};
export const staticsBasketConversionZapAbi = [
    { ...zapFunction, name: "buy" },
    { ...zapFunction, name: "sell" },
    ...staticsBasketConversionErrorAbi,
];
export const staticsBasketConversionHookAbi = [
    ...staticsBasketConversionErrorAbi,
    ...parseAbi([
        "struct ConversionPoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
        "struct ConversionRoute { address[] currencies; ConversionPoolKey[] pools; bytes[] hookData; }",
        "function setPreset(bytes32 poolId,bool buying,ConversionRoute[] paths)",
        "function preset(bytes32 poolId,bool buying) view returns (ConversionRoute[] paths)",
        "event BasketConversionPresetSet(bytes32 indexed poolId,bool indexed buying,bytes32 routesHash)",
    ]),
];
export const staticsBasketConversionRouterAbi = parseAbi([
    `function execute(bytes32 poolId,${step}[] steps,uint256 prefund,${bounds} bounds) returns (int256 quoteDelta)`,
    "error InvalidPackedAmounts()",
]);
const minSqrtPriceLimit = 4295128740n;
const maxSqrtPriceLimit = 1461446703485210103287273052203988822378723970341n;
const shareScale = 10n ** 18n;
function validateZap(shares, r) {
    validateBasketConversionRequest(r);
    validateShareAmount(shares);
}
export function buildBasketConversionZapCall(mode, poolId, shares, receiver, r) {
    validateZap(shares, r);
    return encodeFunctionData({ abi: staticsBasketConversionZapAbi, functionName: mode, args: [poolId, shares, receiver, r] });
}
function validateRouter(poolId, steps, prefund, b) {
    if (steps.length < 1 || steps.length > 4)
        throw new Error("invalid step count");
    uint(prefund, "prefund");
    Object.entries(b).forEach(([name, value]) => uint(value, name));
    const conversion = steps.filter(({ key: pool }) => conversionPoolId(pool) === poolId.toLowerCase());
    if (conversion.length === 0)
        throw new Error("missing conversion step");
    const { currency0, currency1, hooks } = conversion[0].key;
    for (const step of steps) {
        if (!same(step.key.currency0, currency0) || !same(step.key.currency1, currency1)) {
            throw new Error("conversion step currency pair mismatch");
        }
        if (same(step.key.hooks, hooks) && !conversion.includes(step))
            throw new Error("wrong conversion step pool");
    }
    for (const step of conversion) {
        if (!isByteString(step.data))
            throw new Error("invalid conversion step data");
        const [request] = decodeAbiParameters(requestParameters, step.data);
        if (encodeBasketConversionRequest(request).toLowerCase() !== step.data.toLowerCase()) {
            throw new Error("noncanonical conversion step data");
        }
    }
}
export function buildBasketConversionRouterCall(poolId, steps, prefund, b) {
    validateRouter(poolId, steps, prefund, b);
    return encodeFunctionData({ abi: staticsBasketConversionRouterAbi, functionName: "execute", args: [poolId, steps, prefund, b] });
}
export function buildCreateBasketConversionMarketCall(basketId, quote, maximumCreationFee, deadline) {
    return encodeFunctionData({ abi: staticsBasketConversionAbi, functionName: "createBasketConversionMarket", args: [basketId, quote, maximumCreationFee, deadline] });
}
export async function readBasketConversionMarket(client, diamond, poolId) {
    return client.readContract({ address: diamond, abi: staticsBasketConversionAbi, functionName: "basketConversionMarket", args: [poolId] });
}
/** Simulate from the real payer: approvals, lifecycle, route liquidity and fee rounding affect executability. */
export async function simulateBasketConversionZap(client, zap, payer, mode, poolId, shares, receiver, r) {
    validateZap(shares, r);
    return client.simulateContract({ address: zap, account: payer, abi: staticsBasketConversionZapAbi, functionName: mode, args: [poolId, shares, receiver, r] });
}
export async function simulateBasketConversionRouter(client, router, payer, poolId, steps, prefund, b) {
    validateRouter(poolId, steps, prefund, b);
    return client.simulateContract({ address: router, account: payer, abi: staticsBasketConversionRouterAbi, functionName: "execute", args: [poolId, steps, prefund, b] });
}
/** Discover registered identities over an explicit block range; retired markets remain discoverable. */
export async function discoverBasketConversionMarkets(client, diamond, fromBlock, toBlock, basketId) {
    const events = await client.getContractEvents({ address: diamond, abi: staticsBasketConversionAbi,
        eventName: "BasketConversionMarketCreated", args: basketId === undefined ? {} : { basketId }, fromBlock, toBlock });
    return Promise.all(events.map(event => readBasketConversionMarket(client, diamond, event.args.poolId)));
}
export const staticsBasketDistributorAbi = parseAbi([
    "function setBasketDistributor(uint256 basketId,address account,bool allowed)",
    "function isBasketDistributor(uint256 basketId,address account) view returns (bool)",
    "event BasketDistributorSet(uint256 indexed basketId,address indexed account,bool allowed)",
]);
export function buildSetBasketDistributorCall(basketId, account, allowed) {
    return encodeFunctionData({
        abi: staticsBasketDistributorAbi,
        functionName: "setBasketDistributor",
        args: [basketId, account, allowed],
    });
}
async function requireZapDistributor(client, diamond, basketId, zap, blockNumber) {
    if (!await client.readContract({ address: diamond, abi: staticsBasketDistributorAbi,
        functionName: "isBasketDistributor", args: [basketId, zap], blockNumber })) {
        throw new Error("conversion sell unavailable");
    }
}
function readConstituentAmounts(client, diamond, basketId, mode, shares, blockNumber) {
    return client.readContract({ address: diamond, abi: basketQuoteAbi,
        functionName: mode === "buy" ? "quoteMint" : "quoteRedeem", args: [basketId, shares], blockNumber });
}
export async function quoteReviewedBasketConversion(client, diamond, quoter, reviewed, mode, shares, slippageBps) {
    validateShareAmount(shares);
    validateSlippage(slippageBps);
    const { blockNumber, timestamp, market, configuration, basket } = await loadConversionMarket(client, diamond, reviewed);
    if (mode === "sell")
        await requireZapDistributor(client, diamond, market.basketId, configuration.zap, blockNumber);
    if (basket.assets.length !== reviewed.assets.length || basket.assets.length !== reviewed.pools.length ||
        basket.assets.some((asset, index) => !same(asset, reviewed.assets[index])))
        throw new Error("incomplete constituent routes");
    const routes = reviewed.assets.map((asset, index) => {
        const pool = reviewed.pools[index];
        if (same(asset, reviewed.quote)) {
            if (pool !== null)
                throw new Error("quote constituent requires a zero-hop route");
            return { currencies: [asset], pools: [], hookData: [] };
        }
        if (!pool || same(pool.hooks, configuration.hook) ||
            !((same(pool.currency0, reviewed.quote) && same(pool.currency1, asset)) ||
                (same(pool.currency1, reviewed.quote) && same(pool.currency0, asset)))) {
            throw new Error("missing reviewed constituent route");
        }
        return { currencies: [reviewed.quote, asset], pools: [{ ...pool }], hookData: ["0x"] };
    });
    validateConstituentRoutes(routes, basket.assets, market.quote, configuration.hook);
    await requireSupportedRouteCurrencies(client, diamond, routes, blockNumber);
    const amounts = await readConstituentAmounts(client, diamond, market.basketId, mode, shares, blockNumber);
    const legs = await quoteConversionLegs(client, quoter, mode, routes, amounts, blockNumber);
    const { total, request } = buildQuotedRequest(routes, legs, mode, slippageBps, timestamp);
    return { blockNumber, total, request, zap: configuration.zap, basketToken: market.basketToken };
}
export class InsufficientBasketConversionSharesError extends Error {
    requested;
    spendable;
    locked;
    constructor(requested, spendable, locked) {
        super("insufficient spendable basket shares");
        this.requested = requested;
        this.spendable = spendable;
        this.locked = locked;
        this.name = "InsufficientBasketConversionSharesError";
    }
}
function backing(bundleAmount, supply) {
    return (bundleAmount * supply + shareScale - 1n) / shareScale;
}
function buildWalletRouterCall(poolId, pool, quote, mode, shares, request) {
    const buying = mode === "buy";
    const zeroForOne = same(pool.currency0, quote) === buying;
    const step = {
        key: pool,
        params: {
            zeroForOne, amountSpecified: buying ? shares : -shares,
            sqrtPriceLimitX96: zeroForOne ? minSqrtPriceLimit : maxSqrtPriceLimit,
        },
        data: encodeBasketConversionRequest(request),
    };
    return buildBasketConversionRouterCall(poolId, [step], buying ? 0n : shares, {
        maxQuoteIn: buying ? request.limit : 0n,
        minQuoteOut: buying ? 0n : request.limit,
        minBasketOut: buying ? shares : 0n,
        deadline: request.deadline,
    });
}
/** Quote against a trusted deployment. Re-simulate the prepared call from the payer after any approval. */
export async function quoteBasketConversion(client, options) {
    const { diamond, quoter, payer, poolId, chainId, mode, shares, slippageBps, execution } = options;
    const callerRoutes = options.routes === undefined ? undefined : copyRoutes(options.routes);
    const buying = mode === "buy";
    validateShareAmount(shares);
    validateSlippage(slippageBps);
    const { blockNumber, timestamp, market, configuration, basket } = await loadConversionMarket(client, diamond, options);
    const { quote, basketToken, basketId } = market;
    const viaZap = execution.kind === "zap";
    const to = viaZap ? configuration.zap : configuration.router;
    const receiver = viaZap ? execution.receiver ?? payer : payer;
    if (same(to, zeroAddress) || same(payer, zeroAddress) || same(receiver, zeroAddress) ||
        (viaZap && (same(receiver, to) || same(receiver, configuration.poolManager)))) {
        throw new Error("invalid conversion destination");
    }
    if (!buying && viaZap)
        await requireZapDistributor(client, diamond, basketId, to, blockNumber);
    const walletShares = buying ? undefined : await readWalletShares(client, basketToken, payer, blockNumber);
    if (walletShares && walletShares.spendable < shares) {
        throw new InsufficientBasketConversionSharesError(shares, walletShares.spendable, walletShares.locked);
    }
    const usePreset = callerRoutes === undefined;
    const routes = usePreset ? copyRoutes(await client.readContract({
        address: configuration.hook, abi: staticsBasketConversionHookAbi, functionName: "preset",
        args: [poolId, buying], blockNumber,
    })) : callerRoutes;
    if (usePreset && routes.length === 0)
        throw new Error("missing conversion preset routes");
    validateConstituentRoutes(routes, basket.assets, quote, configuration.hook);
    const expectedPresetHash = usePreset ? hashBasketConversionRoutes(routes) : zeroHash;
    const token = buying ? quote : basketToken;
    const spender = buying || viaZap ? to : diamond;
    const [amounts, supply, allowance] = await Promise.all([
        readConstituentAmounts(client, diamond, basketId, mode, shares, blockNumber),
        client.readContract({ address: basketToken, abi: erc20Abi, functionName: "totalSupply", blockNumber }),
        client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [payer, spender], blockNumber }),
        requireSupportedRouteCurrencies(client, diamond, routes, blockNumber),
    ]);
    if (amounts.length !== routes.length || basket.bundleAmounts.length !== routes.length) {
        throw new Error("incomplete constituent amounts");
    }
    uint(supply, "basket supply");
    const nextSupply = buying ? supply + shares : supply - shares;
    uint(nextSupply, "basket supply after conversion");
    const basketLegs = basket.assets.map((asset, index) => {
        const bundle = basket.bundleAmounts[index];
        uint(bundle, "constituent bundle amount");
        const currentBacking = backing(bundle, supply);
        const nextBacking = backing(bundle, nextSupply);
        const baseAmount = buying ? nextBacking - currentBacking : currentBacking - nextBacking;
        const amount = amounts[index];
        const feeAmount = buying ? amount - baseAmount : baseAmount - amount;
        uint(feeAmount, "constituent fee amount");
        return { asset, baseAmount, amount, feeAmount };
    });
    const quoteLegs = await quoteConversionLegs(client, quoter, mode, routes, amounts, blockNumber);
    const { total, request, quoteLimits } = buildQuotedRequest(routes, quoteLegs, mode, slippageBps, timestamp, expectedPresetHash);
    const requiredAllowance = buying ? request.limit : shares;
    const transaction = { to, data: viaZap
            ? buildBasketConversionZapCall(mode, poolId, shares, receiver, request)
            : buildWalletRouterCall(poolId, market.key, quote, mode, shares, request) };
    return {
        chainId, blockNumber, poolId, basketId, basketToken, quoteToken: quote, payer, receiver, mode, shares,
        quoteAmount: total, request, walletShares, transaction,
        approval: {
            token, spender, allowance, requiredAllowance,
            transaction: allowance < requiredAllowance ? { to: token, data: encodeFunctionData({ abi: erc20Abi,
                    functionName: "approve", args: [spender, requiredAllowance] }) } : undefined,
        },
        constituents: basketLegs.map((leg, index) => ({
            ...leg, quoteAmount: quoteLegs[index], quoteLimit: quoteLimits[index], route: routes[index],
        })),
    };
}
/** Check the exact calldata with current balances, fees, restrictions and route liquidity. */
export async function simulateBasketConversionQuote(client, quote) {
    if (await client.getChainId() !== quote.chainId)
        throw new Error("wrong conversion chain");
    return client.call({ account: quote.payer, ...quote.transaction });
}
