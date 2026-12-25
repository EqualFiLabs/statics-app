import { decodeAbiParameters, encodeAbiParameters, encodeFunctionData, erc20Abi, keccak256, parseAbi, parseAbiParameters, zeroAddress, zeroHash, } from "viem";
import { MAX_BASKET_CONSTITUENTS, packBasketAmounts, unpackBasketAmounts } from "./packed-basket-amounts.js";
const key = "(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)";
const step = `(${key} key,(bool zeroForOne,int256 amountSpecified,uint160 sqrtPriceLimitX96) params,bytes data)`;
const bounds = "(uint256 maxQuoteIn,uint256 minQuoteOut,uint256 minBasketOut,uint256 deadline)";
export const staticsBasketConversionAbi = parseAbi([
    "function basketConversionConfiguration() view returns ((address hook,address zap,address router,address poolManager))",
    `function basketConversionMarket(bytes32 poolId) view returns ((${key} key,uint256 basketId,address basketToken,address quote,bool active))`,
    "function createBasketConversionMarket(uint256 basketId,address quote,uint256 maximumCreationFee,uint256 deadline) payable returns (bytes32)",
    "function decommissionBasketConversionMarket(bytes32 poolId)",
    "function mintBasketConversion(bytes32 poolId,uint256 shares,address receiver,uint256[] expected)",
    "function prefundBasketConversion(bytes32 poolId,address payer,uint256 amount)",
    "event BasketConversionMarketCreated(bytes32 indexed poolId,uint256 indexed basketId,address indexed quote)",
    "event BasketConversionMarketDecommissioned(bytes32 indexed poolId)",
]);
export const staticsBasketConversionErrorAbi = parseAbi([
    "error InvalidPackedAmounts()",
    "error InvalidConversionPreset()",
]);
const poolKeyComponents = parseAbiParameters("address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks");
const poolKeyParameters = [{ type: "tuple", components: poolKeyComponents }];
const routeParameter = {
    name: "routes", type: "tuple[]", components: [
        { name: "currencies", type: "address[]" },
        { name: "pools", type: "tuple[]", components: poolKeyComponents },
        { name: "hookData", type: "bytes[]" },
    ],
};
const requestParameter = {
    name: "r", type: "tuple", components: [
        ...parseAbiParameters("uint256 deadline,uint256 limit,bytes routeLimits,bytes32 expectedPresetHash"),
        routeParameter,
    ],
};
const requestParameters = [requestParameter];
const routeParameters = [routeParameter];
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
const maxSwapAmount = (1n << 127n) - 1n;
const minSqrtPriceLimit = 4295128740n;
const maxSqrtPriceLimit = 1461446703485210103287273052203988822378723970341n;
const shareScale = 10n ** 18n;
function conversionPoolId(pool) {
    return keccak256(encodeAbiParameters(poolKeyParameters, [pool]));
}
function same(left, right) {
    return left.toLowerCase() === right.toLowerCase();
}
function validateShareAmount(shares) {
    if (typeof shares !== "bigint" || shares <= 0n || shares > maxSwapAmount)
        throw new Error("invalid shares");
}
function uint(value, label) {
    if (typeof value !== "bigint" || value < 0n || value >= 1n << 256n)
        throw new Error(`invalid ${label}`);
}
/** Bounds include existing basket charges and underlying swaps; no outer conversion fee is added. */
export function validateBasketConversionRequest(r) {
    uint(r.deadline, "deadline");
    uint(r.limit, "aggregate bound");
    const limits = unpackBasketAmounts(r.routeLimits);
    if (!/^0x[0-9a-fA-F]{64}$/.test(r.expectedPresetHash))
        throw new Error("invalid conversion preset hash");
    if (r.expectedPresetHash.toLowerCase() !== zeroHash) {
        if (r.routes.length !== 0)
            throw new Error("preset requests must omit inline routes");
        return;
    }
    if (r.routes.length !== limits.length)
        throw new Error("route count mismatch");
    validateRouteShapes(r.routes);
}
function isByteString(value) {
    return typeof value === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(value);
}
function validateRouteShapes(routes) {
    for (const path of routes) {
        if (path.pools.length > 4 || path.currencies.length !== path.pools.length + 1 || path.hookData.length !== path.pools.length)
            throw new Error("invalid route shape");
        if (path.hookData.some(data => !isByteString(data)))
            throw new Error("invalid route hook data");
        const currencies = path.currencies.map(a => a.toLowerCase());
        if (currencies.some(currency => !/^0x[0-9a-f]{40}$/.test(currency)))
            throw new Error("invalid route currency");
        if (currencies.some(a => /^0x0{40}$/.test(a)) || new Set(currencies).size !== currencies.length)
            throw new Error("native or cyclic route");
        for (let i = 0; i < path.pools.length; i++) {
            const a = currencies[i];
            const b = currencies[i + 1];
            if (path.pools[i].currency0.toLowerCase() !== (a < b ? a : b) || path.pools[i].currency1.toLowerCase() !== (a < b ? b : a))
                throw new Error("pool currencies mismatch");
        }
    }
}
/** Matches the hash emitted by BasketConversionPresetSet for a nonempty preset. */
export function hashBasketConversionRoutes(paths) {
    if (paths.length < 1 || paths.length > MAX_BASKET_CONSTITUENTS)
        throw new Error("invalid constituent route count");
    validateRouteShapes(paths);
    return keccak256(encodeAbiParameters(routeParameters, [paths]));
}
/** Hook modes are exact basket output when buying and exact basket input when selling. */
export function encodeBasketConversionRequest(r) {
    validateBasketConversionRequest(r);
    return encodeAbiParameters(requestParameters, [r]);
}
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
const basketQuoteAbi = parseAbi([
    "function basket(uint256 basketId) view returns ((address token,address creator,uint8 status,address[] assets,uint256[] bundleAmounts,(uint256 minActionShares,uint256 feeShares)[] mintFeeTiers,(uint256 minActionShares,uint256 feeShares)[] redemptionFeeTiers,uint16 flashFeeBps,uint16 originationFeeBps,uint16 extensionFeeBps,uint16 ltvBps,uint16 recoveryPenaltyBps,uint40 loanDuration) result)",
    "function quoteMint(uint256 basketId,uint256 shares) view returns (uint256[])",
    "function quoteRedeem(uint256 basketId,uint256 shares) view returns (uint256[])",
    "function protocolPoolSwapsBlocked(bytes32 poolId) view returns (bool)",
    "function isBasketToken(address token) view returns (bool)",
]);
const singleQuoteParams = `(${key} poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData)`;
const pathQuoteParams = "(address exactCurrency,(address intermediateCurrency,uint24 fee,int24 tickSpacing,address hooks,bytes hookData)[] path,uint128 exactAmount)";
const conversionQuoterAbi = parseAbi([
    `function quoteExactInputSingle(${singleQuoteParams} params) returns (uint256 amount,uint256 gasEstimate)`,
    `function quoteExactOutputSingle(${singleQuoteParams} params) returns (uint256 amount,uint256 gasEstimate)`,
    `function quoteExactInput(${pathQuoteParams} params) returns (uint256 amount,uint256 gasEstimate)`,
    `function quoteExactOutput(${pathQuoteParams} params) returns (uint256 amount,uint256 gasEstimate)`,
]);
async function loadConversionMarket(client, diamond, identity) {
    const { chainId, poolId, quote, basketId } = identity;
    if (await client.getChainId() !== chainId)
        throw new Error("wrong conversion chain");
    const block = await client.getBlock({ blockTag: "latest" });
    const blockNumber = block.number;
    const [market, configuration, blocked] = await Promise.all([
        client.readContract({ address: diamond, abi: staticsBasketConversionAbi,
            functionName: "basketConversionMarket", args: [poolId], blockNumber }),
        client.readContract({ address: diamond, abi: staticsBasketConversionAbi,
            functionName: "basketConversionConfiguration", blockNumber }),
        client.readContract({ address: diamond, abi: basketQuoteAbi,
            functionName: "protocolPoolSwapsBlocked", args: [poolId], blockNumber }),
    ]);
    if (!market.active || blocked || (basketId !== undefined && basketId !== market.basketId) ||
        !same(market.quote, quote) || !same(market.key.hooks, configuration.hook)) {
        throw new Error("conversion market unavailable");
    }
    const [currency0, currency1] = [market.quote.toLowerCase(), market.basketToken.toLowerCase()].sort();
    if (currency0 === currency1 || currency0 === zeroAddress ||
        market.key.currency0.toLowerCase() !== currency0 || market.key.currency1.toLowerCase() !== currency1 ||
        conversionPoolId(market.key) !== poolId.toLowerCase()) {
        throw new Error("conversion market identity mismatch");
    }
    const basket = await client.readContract({ address: diamond, abi: basketQuoteAbi,
        functionName: "basket", args: [market.basketId], blockNumber });
    if (basket.status !== 0 || !same(basket.token, market.basketToken))
        throw new Error("conversion market unavailable");
    if (basket.assets.length < 1 || basket.assets.length > MAX_BASKET_CONSTITUENTS) {
        throw new Error("invalid constituent route count");
    }
    return { blockNumber, timestamp: block.timestamp, market, configuration, basket };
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
function copyRoutes(paths) {
    return paths.map(path => ({
        currencies: [...path.currencies], pools: path.pools.map(pool => ({ ...pool })), hookData: [...path.hookData],
    }));
}
function validateConstituentRoutes(routes, assets, quote, hook) {
    if (routes.length !== assets.length ||
        routes.some(({ currencies, pools }, index) => currencies.length === 0 || !same(currencies[0], quote) ||
            !same(currencies[currencies.length - 1], assets[index]) ||
            pools.some((pool) => same(pool.hooks, hook)))) {
        throw new Error("invalid constituent routes");
    }
    validateRouteShapes(routes);
}
async function requireSupportedRouteCurrencies(client, diamond, routes, blockNumber) {
    const currencies = new Set(routes.flatMap(path => path.currencies.map(currency => currency.toLowerCase())));
    const basketCurrencies = await Promise.all([...currencies].map(currency => client.readContract({
        address: diamond, abi: basketQuoteAbi, functionName: "isBasketToken", args: [currency], blockNumber,
    })));
    if (basketCurrencies.some(Boolean))
        throw new Error("basket tokens are unsupported in constituent routes");
}
function validateSlippage(slippageBps) {
    if (typeof slippageBps !== "bigint" || slippageBps < 0n || slippageBps > 500n)
        throw new Error("invalid slippage");
}
async function quoteConversionLegs(client, quoter, mode, routes, amounts, blockNumber) {
    if (amounts.length !== routes.length)
        throw new Error("incomplete constituent amounts");
    const buying = mode === "buy";
    return Promise.all(routes.map(async ({ pools, currencies, hookData }, index) => {
        const exactAmount = amounts[index];
        uint(exactAmount, "constituent amount");
        if (pools.length === 0 || exactAmount === 0n)
            return exactAmount;
        if (exactAmount > maxSwapAmount)
            throw new Error("constituent amount exceeds the swap limit");
        const exactCurrency = currencies[pools.length];
        const result = pools.length === 1
            ? await client.simulateContract({
                address: quoter, abi: conversionQuoterAbi,
                functionName: buying ? "quoteExactOutputSingle" : "quoteExactInputSingle",
                args: [{ poolKey: pools[0], zeroForOne: same(pools[0].currency0, buying ? currencies[0] : exactCurrency),
                        exactAmount, hookData: hookData[0] }],
                blockNumber,
            })
            : await client.simulateContract({
                address: quoter, abi: conversionQuoterAbi,
                functionName: buying ? "quoteExactOutput" : "quoteExactInput",
                args: [{ exactCurrency, exactAmount, path: (buying ? pools : [...pools].reverse()).map((pool, hop) => {
                            const routeIndex = buying ? hop : pools.length - 1 - hop;
                            return { intermediateCurrency: currencies[routeIndex], fee: pool.fee, tickSpacing: pool.tickSpacing,
                                hooks: pool.hooks, hookData: hookData[routeIndex] };
                        }) }],
                blockNumber,
            });
        const [quoteAmount] = result.result;
        uint(quoteAmount, "constituent quote");
        if (quoteAmount === 0n)
            throw new Error("constituent route returned no quote");
        if (quoteAmount > maxSwapAmount)
            throw new Error("constituent quote exceeds the swap limit");
        return quoteAmount;
    }));
}
function buildQuotedRequest(routes, legs, mode, slippageBps, timestamp, expectedPresetHash = zeroHash) {
    const total = legs.reduce((acc, amount) => acc + amount, 0n);
    if (total > maxSwapAmount)
        throw new Error("aggregate quote exceeds the swap limit");
    const bound = (value) => mode === "buy"
        ? (value * (10000n + slippageBps) + 9999n) / 10000n
        : value * (10000n - slippageBps) / 10000n;
    const quoteLimits = legs.map(bound);
    const request = {
        deadline: timestamp + 120n,
        limit: bound(total),
        routeLimits: packBasketAmounts(quoteLimits),
        expectedPresetHash,
        routes: expectedPresetHash === zeroHash ? routes : [],
    };
    if (request.limit === 0n)
        throw new Error("conversion quote too small");
    return { total, request, quoteLimits };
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
export const staticsBasketWalletBalanceAbi = parseAbi([
    "function lockedBalanceOf(address wallet) view returns (uint256)",
    "function spendableBalanceOf(address wallet) view returns (uint256)",
]);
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
async function readWalletShares(client, token, payer, blockNumber) {
    const [locked, spendable] = await Promise.all([
        client.readContract({ address: token, abi: staticsBasketWalletBalanceAbi,
            functionName: "lockedBalanceOf", args: [payer], blockNumber }),
        client.readContract({ address: token, abi: staticsBasketWalletBalanceAbi,
            functionName: "spendableBalanceOf", args: [payer], blockNumber }),
    ]);
    return { locked, spendable };
}
/** Check the exact calldata with current balances, fees, restrictions and route liquidity. */
export async function simulateBasketConversionQuote(client, quote) {
    if (await client.getChainId() !== quote.chainId)
        throw new Error("wrong conversion chain");
    return client.call({ account: quote.payer, ...quote.transaction });
}
