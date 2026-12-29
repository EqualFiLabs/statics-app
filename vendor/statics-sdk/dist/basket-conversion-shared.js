import { encodeAbiParameters, keccak256, parseAbi, parseAbiParameters, zeroAddress, zeroHash, } from "viem";
import { MAX_BASKET_CONSTITUENTS, packBasketAmounts, unpackBasketAmounts } from "./packed-basket-amounts.js";
export const key = "(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)";
const maxSwapAmount = (1n << 127n) - 1n;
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
const poolKeyComponents = parseAbiParameters("address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks");
const poolKeyParameters = [{ type: "tuple", components: poolKeyComponents }];
const routeParameter = {
    name: "routes", type: "tuple[]", components: [
        { name: "currencies", type: "address[]" },
        { name: "pools", type: "tuple[]", components: poolKeyComponents },
        { name: "hookData", type: "bytes[]" },
    ],
};
export const requestParameter = {
    name: "r", type: "tuple", components: [
        ...parseAbiParameters("uint256 deadline,uint256 limit,bytes routeLimits,bytes32 expectedPresetHash"),
        routeParameter,
    ],
};
export const requestParameters = [requestParameter];
const routeParameters = [routeParameter];
export function conversionPoolId(pool) {
    return keccak256(encodeAbiParameters(poolKeyParameters, [pool]));
}
export function same(left, right) {
    return left.toLowerCase() === right.toLowerCase();
}
export function validateShareAmount(shares) {
    if (typeof shares !== "bigint" || shares <= 0n || shares > maxSwapAmount)
        throw new Error("invalid shares");
}
export function uint(value, label) {
    if (typeof value !== "bigint" || value < 0n || value >= 1n << 256n)
        throw new Error(`invalid ${label}`);
}
/** Bounds include existing basket charges and underlying swaps; no outer conversion fee is added. */
export function validateBasketConversionRequest(r) {
    validateConversionRequest(r, false);
}
export function validateConversionRequest(r, allowSkippedRoutes) {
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
    const paths = allowSkippedRoutes ? r.routes.filter((route, i) => limits[i] !== 0n || !isSkippedRoute(route)) : r.routes;
    validateRouteShapes(paths);
}
function isSkippedRoute(route) {
    return route.currencies.length === 0 && route.pools.length === 0 && route.hookData.length === 0;
}
export function isByteString(value) {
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
export const basketQuoteAbi = parseAbi([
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
export async function loadConversionMarket(client, diamond, identity, repayment = false) {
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
    const permittedStatus = basket.status === 0 || (repayment && (basket.status === 1 || basket.status === 2));
    if (!permittedStatus || !same(basket.token, market.basketToken))
        throw new Error("conversion market unavailable");
    if (basket.assets.length < 1 || basket.assets.length > MAX_BASKET_CONSTITUENTS) {
        throw new Error("invalid constituent route count");
    }
    return { blockNumber, timestamp: block.timestamp, market, configuration, basket };
}
export function copyRoutes(paths) {
    return paths.map(path => ({
        currencies: [...path.currencies], pools: path.pools.map(pool => ({ ...pool })), hookData: [...path.hookData],
    }));
}
export function validateConstituentRoutes(routes, assets, quote, hook, impairedAssets = []) {
    if (routes.length !== assets.length)
        throw new Error("invalid constituent routes");
    const impairedCurrencies = new Set(assets.filter((_, index) => impairedAssets[index]).map(asset => asset.toLowerCase()));
    const healthyRoutes = routes.filter(({ currencies, pools }, index) => {
        if (impairedAssets[index])
            return false;
        if (currencies.length === 0 || !same(currencies[0], quote) ||
            !same(currencies[currencies.length - 1], assets[index]) || pools.some(pool => same(pool.hooks, hook))) {
            throw new Error("invalid constituent routes");
        }
        if (currencies.some(currency => impairedCurrencies.has(currency.toLowerCase()))) {
            throw new Error("impaired currency in constituent route");
        }
        return true;
    });
    validateRouteShapes(healthyRoutes);
}
export async function requireSupportedRouteCurrencies(client, diamond, routes, blockNumber) {
    const currencies = new Set(routes.flatMap(path => path.currencies.map(currency => currency.toLowerCase())));
    const basketCurrencies = await Promise.all([...currencies].map(currency => client.readContract({
        address: diamond, abi: basketQuoteAbi, functionName: "isBasketToken", args: [currency], blockNumber,
    })));
    if (basketCurrencies.some(Boolean))
        throw new Error("basket tokens are unsupported in constituent routes");
}
export function validateSlippage(slippageBps) {
    if (typeof slippageBps !== "bigint" || slippageBps < 0n || slippageBps > 500n)
        throw new Error("invalid slippage");
}
export async function quoteConversionLegs(client, quoter, mode, routes, amounts, blockNumber) {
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
export function buildQuotedRequest(routes, legs, mode, slippageBps, timestamp, expectedPresetHash = zeroHash, allowZero = false) {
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
    if (request.limit === 0n && !allowZero)
        throw new Error("conversion quote too small");
    return { total, request, quoteLimits };
}
export const staticsBasketWalletBalanceAbi = parseAbi([
    "function lockedBalanceOf(address wallet) view returns (uint256)",
    "function spendableBalanceOf(address wallet) view returns (uint256)",
]);
export async function readWalletShares(client, token, payer, blockNumber) {
    const [locked, spendable] = await Promise.all([
        client.readContract({ address: token, abi: staticsBasketWalletBalanceAbi,
            functionName: "lockedBalanceOf", args: [payer], blockNumber }),
        client.readContract({ address: token, abi: staticsBasketWalletBalanceAbi,
            functionName: "spendableBalanceOf", args: [payer], blockNumber }),
    ]);
    return { locked, spendable };
}
