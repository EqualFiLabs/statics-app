import { decodeFunctionResult, encodeFunctionData, erc20Abi, isAddress, parseAbi, parseAbiParameters, parseEventLogs, zeroAddress, zeroHash, } from "viem";
import { InsufficientBasketConversionSharesError, staticsBasketConversionHookAbi } from "./basket-conversion.js";
import { buildQuotedRequest, copyRoutes, hashBasketConversionRoutes, loadConversionMarket, quoteConversionLegs, readWalletShares, requestParameter, requireSupportedRouteCurrencies, same, uint, validateConstituentRoutes, validateConversionRequest, validateSlippage, } from "./basket-conversion-shared.js";
import { staticsLendingErrorAbi, staticsWalletCreditAbi } from "./basket-wallet.js";
import { robinhoodChain } from "./generated/robinhoodChain.js";
const creditRequest = { ...requestParameter, name: "request" };
const creditSale = {
    type: "function", name: "borrowToQuote", stateMutability: "nonpayable",
    inputs: [...parseAbiParameters("bytes32 poolId,uint256 sharesIn"), creditRequest],
    outputs: parseAbiParameters("uint256 loanId,uint256 quoteOut"),
};
const creditPayment = {
    type: "function", stateMutability: "nonpayable",
    inputs: [...parseAbiParameters("bytes32 poolId,uint256 loanId"), creditRequest],
    outputs: parseAbiParameters("uint256 quoteIn"),
};
const creditEvents = parseAbi([
    "event LoanBorrowedToQuote(uint256 indexed loanId,bytes32 indexed poolId,address indexed borrower,address quote,uint256 quoteAmount)",
    "event LoanRepaidWithQuote(uint256 indexed loanId,bytes32 indexed poolId,address indexed payer,address quote,uint256 quoteAmount)",
    "event LoanExtendedWithQuote(uint256 indexed loanId,bytes32 indexed poolId,address indexed payer,address quote,uint256 quoteAmount)",
]);
export const staticsBasketCreditConversionAbi = [
    creditSale,
    { ...creditPayment, name: "repayWithQuote" },
    { ...creditPayment, name: "extendWithQuote" },
    ...creditEvents,
];
export const staticsBasketCreditConversionErrorAbi = [
    ...staticsLendingErrorAbi,
    ...parseAbi([
        "error CreditMarketMismatch(bytes32 poolId,uint256 loanBasketId,uint256 marketBasketId)",
        "error CreditConversionArrivalMismatch(address asset)",
        "error CreditConversionImpairmentChanged(uint256 basketId)",
        "error ConversionUnavailable()",
        "error InvalidConversionPreset()",
        "error InvalidConversionRoute()",
        "error ConversionExpired()",
        "error ConversionBound()",
        "error InexactConversionTransfer()",
    ]),
];
const creditStateAbi = parseAbi([
    "function isBasketAssetImpaired(uint256 basketId,address asset) view returns (bool)",
    "function pausedActions() view returns (uint256)",
]);
const action = { borrow: 1n << 1n, extend: 1n << 2n };
const maximumMaturity = (1n << 40n) - 1n;
const creditFunction = { borrow: "borrowToQuote", repay: "repayWithQuote", extend: "extendWithQuote" };
function validateShares(sharesIn) {
    uint(sharesIn, "shares");
    if (sharesIn === 0n)
        throw new Error("invalid shares");
}
function buildCreditCall(operation, poolId, amount, request) {
    if (operation === "borrow")
        validateShares(amount);
    else
        uint(amount, "loan ID");
    validateConversionRequest(request, operation === "repay");
    return encodeFunctionData({ abi: staticsBasketCreditConversionAbi, functionName: creditFunction[operation],
        args: [poolId, amount, request] });
}
export function buildBorrowToQuoteCall(poolId, sharesIn, request) {
    return buildCreditCall("borrow", poolId, sharesIn, request);
}
export function buildRepayWithQuoteCall(poolId, loanId, request) {
    return buildCreditCall("repay", poolId, loanId, request);
}
export function buildExtendWithQuoteCall(poolId, loanId, request) {
    return buildCreditCall("extend", poolId, loanId, request);
}
function validateQuoteOptions(options) {
    if (![options.diamond, options.quoter, options.payer, options.quote].every(address => isAddress(address, { strict: false }) && !same(address, zeroAddress)))
        throw new Error("invalid credit conversion address");
    if (options.chainId === robinhoodChain.chainId && !same(options.quote, robinhoodChain.contracts.usdg.address)) {
        throw new Error("credit conversion requires USDG");
    }
    if (options.expectedPresetHash !== undefined && (options.routes !== undefined ||
        !/^0x[0-9a-fA-F]{64}$/.test(options.expectedPresetHash) || options.expectedPresetHash.toLowerCase() === zeroHash)) {
        throw new Error("invalid expected credit conversion preset");
    }
    validateSlippage(options.slippageBps);
    uint(options.basketId, "basket ID");
    if (options.operation === "borrow")
        validateShares(options.sharesIn);
    else
        uint(options.loanId, "loan ID");
}
function requireConstituentOrder(actual, expected) {
    if (actual.length !== expected.length || actual.some((address, index) => !same(address, expected[index]))) {
        throw new Error("credit does not match market constituents");
    }
}
async function loadCreditTerms(client, options, context) {
    const { diamond, payer, basketId, operation } = options;
    const { basket, blockNumber, timestamp } = context;
    if (operation !== "repay") {
        const paused = await client.readContract({ address: diamond, abi: creditStateAbi, functionName: "pausedActions", blockNumber });
        if ((paused & action[operation]) !== 0n)
            throw new Error(`credit ${operation} paused`);
    }
    if (operation === "borrow") {
        const { sharesIn } = options;
        const [borrowQuote, walletShares] = await Promise.all([
            client.readContract({ address: diamond, abi: staticsWalletCreditAbi, functionName: "quoteBorrow",
                args: [basketId, sharesIn], blockNumber }),
            readWalletShares(client, basket.token, payer, blockNumber),
        ]);
        if (walletShares.spendable < sharesIn) {
            throw new InsufficientBasketConversionSharesError(sharesIn, walletShares.spendable, walletShares.locked);
        }
        requireConstituentOrder(borrowQuote.assets, basket.assets);
        return { operation, sharesIn, borrowQuote, walletShares, borrower: payer, amounts: borrowQuote.principals };
    }
    const { loanId } = options;
    const loan = await client.readContract({ address: diamond, abi: staticsWalletCreditAbi, functionName: "loan",
        args: [loanId], blockNumber });
    if (same(loan.borrower, zeroAddress))
        throw new Error("loan not found");
    if (loan.basketId !== basketId)
        throw new Error("loan does not match the conversion market basket");
    requireConstituentOrder(loan.assets, basket.assets);
    if (operation === "repay")
        return { operation, loanId, loan, borrower: loan.borrower, amounts: loan.principals };
    if (!same(payer, loan.borrower))
        throw new Error("only the borrower can extend the loan");
    const maturity = BigInt(loan.maturity);
    if (timestamp > maturity)
        throw new Error("loan expired");
    const nextMaturity = maturity + BigInt(basket.loanDuration);
    if (nextMaturity > maximumMaturity)
        throw new Error("loan maturity overflow");
    const [assets, amounts] = await client.readContract({ address: diamond, abi: staticsWalletCreditAbi,
        functionName: "quoteExtension", args: [loanId], blockNumber });
    requireConstituentOrder(assets, basket.assets);
    return { operation, loanId, loan, maturity, nextMaturity, borrower: loan.borrower, amounts };
}
async function readCreditRoutes(client, options, context, impaired, callerRoutes) {
    const { blockNumber, basket, configuration, market } = context;
    const { diamond, poolId, operation } = options;
    const buying = operation !== "borrow";
    const routes = callerRoutes ?? copyRoutes(await client.readContract({ address: configuration.hook,
        abi: staticsBasketConversionHookAbi, functionName: "preset", args: [poolId, buying], blockNumber }));
    if (!callerRoutes && routes.length === 0)
        throw new Error("missing credit conversion preset routes");
    validateConstituentRoutes(routes, basket.assets, market.quote, configuration.hook, impaired);
    const expectedPresetHash = callerRoutes ? zeroHash : hashBasketConversionRoutes(routes);
    if (options.expectedPresetHash !== undefined && expectedPresetHash !== options.expectedPresetHash.toLowerCase()) {
        throw new Error("credit conversion preset changed");
    }
    await requireSupportedRouteCurrencies(client, diamond, routes.filter((_, index) => !impaired[index]), blockNumber);
    const requestRoutes = callerRoutes
        ? routes.map((route, index) => impaired[index] ? { currencies: [], pools: [], hookData: [] } : route)
        : routes;
    return { routes: requestRoutes, expectedPresetHash };
}
/** Estimate the USDG receipt or cost at one block. Simulate the exact prepared call before submission. */
export async function quoteBasketCreditConversion(client, options) {
    const { chainId, diamond, quoter, payer, poolId, basketId, operation, slippageBps } = options;
    validateQuoteOptions(options);
    const callerRoutes = options.routes === undefined ? undefined : copyRoutes(options.routes);
    const context = await loadConversionMarket(client, diamond, options, operation === "repay");
    const { blockNumber, timestamp, market, configuration, basket } = context;
    const { quote: quoteToken, basketToken } = market;
    const { zap } = configuration;
    if (same(zap, zeroAddress) || same(configuration.hook, zeroAddress))
        throw new Error("credit conversion unavailable");
    const [credit, impaired] = await Promise.all([
        loadCreditTerms(client, options, context),
        Promise.all(basket.assets.map(asset => client.readContract({ address: diamond, abi: creditStateAbi,
            functionName: "isBasketAssetImpaired", args: [basketId, asset], blockNumber }))),
    ]);
    const buying = operation !== "borrow";
    if (operation !== "repay" && impaired.some(Boolean))
        throw new Error("credit conversion requires a healthy basket");
    const { amounts: creditAmounts, ...terms } = credit;
    if (creditAmounts.length !== basket.assets.length)
        throw new Error("incomplete credit constituent amounts");
    const amounts = creditAmounts.map((amount, index) => impaired[index] ? 0n : amount);
    const { routes, expectedPresetHash } = await readCreditRoutes(client, options, context, impaired, callerRoutes);
    const mode = buying ? "buy" : "sell";
    const legs = await quoteConversionLegs(client, quoter, mode, routes, amounts, blockNumber);
    const { total, request, quoteLimits } = buildQuotedRequest(routes, legs, mode, slippageBps, timestamp, expectedPresetHash, buying);
    const boundedRequest = credit.operation === "extend" && credit.maturity < request.deadline
        ? { ...request, deadline: credit.maturity } : request;
    const approval = buying && boundedRequest.limit !== 0n
        ? await readCreditApproval(client, payer, quoteToken, zap, boundedRequest.limit, blockNumber) : undefined;
    return {
        ...terms,
        chainId, blockNumber, timestamp, poolId, basketId, basketToken, quoteToken, payer, zap,
        quoteAmount: total,
        request: boundedRequest,
        transaction: { to: diamond, data: buildCreditCall(credit.operation, poolId, credit.operation === "borrow" ? credit.sharesIn : credit.loanId, boundedRequest) },
        approval,
        constituents: basket.assets.map((asset, index) => ({
            asset, amount: amounts[index], impaired: impaired[index], quoteAmount: legs[index], quoteLimit: quoteLimits[index],
            route: routes[index],
        })),
        tradingCosts: { feeAmount: null, priceImpactBps: null },
    };
}
async function readCreditApproval(client, payer, token, spender, requiredAllowance, blockNumber) {
    const allowance = await client.readContract({ address: token, abi: erc20Abi, functionName: "allowance",
        args: [payer, spender], blockNumber });
    return { token, spender, allowance, requiredAllowance, transaction: allowance < requiredAllowance
            ? { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, requiredAllowance] }) }
            : undefined };
}
function validateQuoteSettlement(quote, quoteAmount) {
    if (quote.operation === "borrow" ? quoteAmount < quote.request.limit : quoteAmount > quote.request.limit) {
        throw new Error("credit settlement exceeds the prepared quote bounds");
    }
}
/** Simulate the full prepared Diamond call from the payer after any approval and before submission. */
export async function simulateBasketCreditConversionQuote(client, quote) {
    if (await client.getChainId() !== quote.chainId)
        throw new Error("wrong conversion chain");
    const { data } = await client.call({ account: quote.payer, ...quote.transaction });
    return decodeBasketCreditConversionSimulationResult(data, quote);
}
/** Decode the exact prepared call's result when the caller runs its own transaction simulation. */
export function decodeBasketCreditConversionSimulationResult(data, quote) {
    if (!data)
        throw new Error("credit conversion returned no result");
    const result = decodeFunctionResult({ abi: staticsBasketCreditConversionAbi,
        functionName: creditFunction[quote.operation], data });
    const [loanId, quoteAmount] = typeof result === "bigint" ? [undefined, result] : result;
    validateQuoteSettlement(quote, quoteAmount);
    return { loanId: loanId ?? (quote.operation === "borrow" ? undefined : quote.loanId), quoteAmount };
}
const settlementEvent = { borrow: "LoanBorrowedToQuote", repay: "LoanRepaidWithQuote", extend: "LoanExtendedWithQuote" };
/** Verify a mined receipt against the prepared credit operation and return actual USDG settlement. */
export function validateBasketCreditConversionReceipt(receipt, quote) {
    if (receipt.status !== "success")
        throw new Error("credit conversion transaction reverted");
    const logs = receipt.logs.filter(log => same(log.address, quote.transaction.to));
    const settlements = parseEventLogs({ abi: creditEvents, logs }).filter(({ eventName, args }) => eventName === settlementEvent[quote.operation] && args.poolId.toLowerCase() === quote.poolId.toLowerCase() &&
        same(args.quote, quote.quoteToken) && same("borrower" in args ? args.borrower : args.payer, quote.payer) &&
        (quote.operation === "borrow" || args.loanId === quote.loanId));
    if (settlements.length !== 1)
        throw new Error("missing or ambiguous credit conversion settlement event");
    const { loanId, quoteAmount } = settlements[0].args;
    validateQuoteSettlement(quote, quoteAmount);
    if (quote.operation === "borrow") {
        const { feeShares, collateralShares, debtShares, penaltyShares } = quote.borrowQuote;
        const events = parseEventLogs({ abi: staticsWalletCreditAbi, logs, eventName: "LoanOriginated" })
            .filter(({ args }) => args.loanId === loanId && args.basketId === quote.basketId &&
            same(args.borrower, quote.borrower) && same(args.receiver, quote.payer) && args.sharesIn === quote.sharesIn &&
            args.feeShares === feeShares && args.collateralShares === collateralShares && args.debtShares === debtShares &&
            args.penaltyShares === penaltyShares);
        if (events.length !== 1)
            throw new Error("missing or ambiguous loan origination event");
        return { loanId, quoteAmount, maturity: BigInt(events[0].args.maturity) };
    }
    if (quote.operation === "extend") {
        const events = parseEventLogs({ abi: staticsWalletCreditAbi, logs, eventName: "LoanExtended" })
            .filter(({ args }) => args.loanId === loanId && BigInt(args.maturity) === quote.nextMaturity);
        if (events.length !== 1)
            throw new Error("missing or ambiguous loan extension event");
        return { loanId, quoteAmount, maturity: BigInt(events[0].args.maturity) };
    }
    const events = parseEventLogs({ abi: staticsWalletCreditAbi, logs, eventName: "LoanRepaid" })
        .filter(({ args }) => args.loanId === loanId && same(args.borrower, quote.borrower) && same(args.payer, quote.payer));
    if (events.length !== 1)
        throw new Error("missing or ambiguous loan repayment event");
    return { loanId, quoteAmount };
}
