import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BasketStatus,
  basketTokenAbi,
  buildAppendPoolRewardAssetCall,
  buildAttachRangeLiquidityCall,
  buildClaimRangeLpRewardsCall,
  buildCollectRangeNativeFeesCall,
  buildExitRangeLiquidityCall,
  buildFundPoolRewardCall,
  buildIncreaseRangeLiquidityCall,
  buildSetGaugeRewardAssetAllowedCall,
  buildApproveV4PositionCall,
  buildClaimRewardsCall,
  buildClosePositionCall,
  buildCreateAndStakeCall,
  buildCreateBasketTransaction,
  buildCreatePositionCall,
  buildDepositETHTransaction,
  buildDepositWETHCall,
  buildMintCall,
  buildMintPeggedCall,
  buildMintV4PositionCall,
  buildOptInRewardAssetsCall,
  buildOptOutRewardAssetsCall,
  buildPermit2ApproveCall,
  buildRedeemCall,
  buildRedeemPeggedCall,
  buildRecombineToETHCall,
  buildRecombineToWETHCall,
  buildUnstakeCall,
  staticsAbi,
  staticsDollarCoreAbi,
  staticsDollarRiskTokenAbi,
  staticsDollarTokenAbi,
  staticsRangeGaugeAbi,
  staticsPositionMarketAbi,
  maximumLiquidityForAmounts,
  permit2AllowanceAbi,
  quoteBorrowAndProvideLiquidity,
  v4PositionManagerReadAbi,
  v4StateViewReadAbi,
  wethAbi,
} from "@statics-protocol/sdk";
import {
  buildBorrowCall,
  buildBorrowAndProvideLiquidityCall,
  buildBasketHolderRewardMask,
  buildClaimBasketHolderRewardsCall,
  buildClaimBasketHolderRewardForCall,
  buildExtendCall,
  buildFundBasketHolderRewardsCall,
  buildRecoverCall,
  buildRepayCall,
  buildSetBasketHolderThirdPartyClaimsAllowedCall,
  discoverWalletLoanIds,
  staticsBasketHolderRewardsAbi,
  staticsBasketRewardLedgerAbi,
  staticsBasketWalletTokenAbi,
  staticsPositionPortfolioAbi,
  staticsWalletCreditAbi,
} from "@statics-protocol/sdk/basket-wallet";
import {
  createPublicClient,
  createWalletClient,
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  http,
  encodeErrorResult,
  keccak256,
  parseAbi,
  parseEventLogs,
  parseEther,
  toHex,
} from "viem";
import { generateMnemonic, mnemonicToAccount } from "viem/accounts";
import { wordlist } from "@scure/bip39/wordlists/english";

import {
  defaultProtocolRoot,
  deployLocalDollar,
  seedLocalBasket,
} from "../../scripts/lib/local-dollar.mjs";

const siteRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const protocolRoot = defaultProtocolRoot(siteRoot);
const BPS = 10_000n;
const minimum = (amount) => (amount * 9_950n) / BPS;
const maximum = (amount) => (amount * 10_050n + BPS - 1n) / BPS;
const fullRange = (spacing) => [
  Math.ceil(-887_272 / spacing) * spacing,
  Math.floor(887_272 / spacing) * spacing,
];
const Q96 = 1n << 96n;
const localChainId = 31_337;
const createXAddress = "0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed";
const createXCodeHash = "0xbd8a7ea8cfca7b4e5f5041d7d4b17bc317c5ce42cfbc42066a00cf26b43eb53f";
const mockOracleAbi = [
  {
    type: "function",
    name: "setUpdatedAt",
    stateMutability: "nonpayable",
    inputs: [{ name: "updatedAt_", type: "uint256" }],
    outputs: [],
  },
];

async function availablePort() {
  const server = createServer();
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 18_545;
  await new Promise((resolveClose) => server.close(resolveClose));
  return port;
}

async function waitForRpc(rpcUrl) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      });
      if (response.ok) return;
    } catch {
      // Anvil is still starting.
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error("Anvil did not become ready.");
}

const port = await availablePort();
const rpcUrl = `http://127.0.0.1:${port}`;
const mnemonic = generateMnemonic(wordlist);
const account = mnemonicToAccount(mnemonic);
const recoveryAccount = mnemonicToAccount(mnemonic, { addressIndex: 1 });
const derivedPrivateKey = account.getHdKey().privateKey;
if (!derivedPrivateKey) throw new Error("Could not derive the ephemeral Anvil account.");
const privateKey = toHex(derivedPrivateKey);
const anvil = spawn(
  "anvil",
  [
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "--chain-id",
    String(localChainId),
    "--mnemonic",
    mnemonic,
    "--balance",
    "1000",
    "--silent",
  ],
  { stdio: "ignore" }
);

try {
  await waitForRpc(rpcUrl);
  const publicClient = createPublicClient({ transport: http(rpcUrl) });
  assert.equal(await publicClient.getChainId(), localChainId);
  const createXFixture = JSON.parse(
    readFileSync(resolve(protocolRoot, "test/fixtures/createx-v1.json"), "utf8")
  );
  assert.equal(createXFixture.address, createXAddress);
  assert.equal(createXFixture.codeHash, createXCodeHash);
  assert.equal(keccak256(createXFixture.runtime), createXCodeHash);
  assert.equal((await publicClient.getCode({ address: createXAddress })) ?? "0x", "0x");
  // Mirror the protocol's CreateX fixture in this test's fresh loopback Anvil.
  await publicClient.request({
    method: "anvil_setCode",
    params: [createXAddress, createXFixture.runtime],
  });
  const installedCreateX = await publicClient.getCode({ address: createXAddress });
  assert.equal(installedCreateX, createXFixture.runtime);
  assert.equal(keccak256(installedCreateX), createXCodeHash);

  const deployment = await deployLocalDollar({
    protocolRoot,
    rpcUrl,
    privateKey,
    quiet: true,
    requireGenesis: false,
  });
  const walletClient = createWalletClient({ account, transport: http(rpcUrl) });
  const recoveryWalletClient = createWalletClient({
    account: recoveryAccount,
    transport: http(rpcUrl),
  });
  const fixture = await seedLocalBasket({ deployment, rpcUrl, privateKey });
  if (
    deployment.chainId !== localChainId ||
    fixture.receipt.blockNumber < deployment.deploymentStartBlock
  ) {
    throw new Error("Local basket fixture is not bound to the verified deployment range.");
  }
  const creationEvents = await publicClient.getContractEvents({
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    eventName: "BasketCreated",
    fromBlock: deployment.deploymentStartBlock,
    toBlock: "latest",
    strict: true,
  });
  if (!creationEvents.some((event) => event.args.basketId === fixture.basketId)) {
    throw new Error("Local basket fixture is not discoverable from its indexed creation event.");
  }

  const send = async (to, data, value = 0n, client = walletClient) => {
    const simulation = await publicClient.call({
      account: client.account.address,
      to,
      data,
      value,
    });
    const hash = await client.sendTransaction({ to, data, value });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`Local transaction ${hash} reverted.`);
    return { receipt, simulationData: simulation.data };
  };
  const positionCreationFee = await publicClient.readContract({
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "positionCreationFee",
  });

  const assertAvailableRecombination = (functionName, simulationData) => {
    if (!simulationData) throw new Error(`${functionName} simulation returned no result.`);
    const [status, collateralOut] = decodeFunctionResult({
      abi: staticsAbi,
      functionName,
      data: simulationData,
    });
    if (status !== 0 || collateralOut === 0n) {
      throw new Error(
        `${functionName} simulation did not prove an available, nonzero collateral exit.`
      );
    }
  };

  const profile = await publicClient.readContract({
    address: deployment.contracts.core,
    abi: staticsDollarCoreAbi,
    functionName: "collateralProfile",
    args: [1n],
  });
  const amount = parseEther("0.01");

  const ethPreview = await publicClient.readContract({
    address: deployment.contracts.core,
    abi: staticsDollarCoreAbi,
    functionName: "previewDeposit",
    args: [1n, amount],
  });
  const ethDeposit = buildDepositETHTransaction(
    amount,
    account.address,
    account.address,
    minimum(ethPreview.staticsDollarMinted),
    minimum(ethPreview.sharesMinted)
  );
  await send(deployment.contracts.gateway, ethDeposit.data, ethDeposit.value);

  const firstDollarBalance = await publicClient.readContract({
    address: deployment.contracts.dollar,
    abi: staticsDollarTokenAbi,
    functionName: "balanceOf",
    args: [account.address],
  });
  const firstRiskBalance = await publicClient.readContract({
    address: deployment.contracts.risk,
    abi: staticsDollarRiskTokenAbi,
    functionName: "balanceOf",
    args: [account.address, profile.activeSeriesId],
  });
  if (firstDollarBalance === 0n || firstRiskBalance === 0n) {
    throw new Error("ETH deposit did not mint real Dollar and Risk balances.");
  }

  await send(
    deployment.contracts.dollar,
    encodeFunctionData({
      abi: staticsDollarTokenAbi,
      functionName: "approve",
      args: [deployment.contracts.gateway, firstDollarBalance],
    })
  );
  await send(
    deployment.contracts.risk,
    encodeFunctionData({
      abi: staticsDollarRiskTokenAbi,
      functionName: "setApprovalForAll",
      args: [deployment.contracts.gateway, true],
    })
  );
  const ethRecombinePreview = await publicClient.readContract({
    address: deployment.contracts.core,
    abi: staticsDollarCoreAbi,
    functionName: "previewRecombine",
    args: [profile.activeSeriesId, firstDollarBalance],
  });
  const ethRecombination = await send(
    deployment.contracts.gateway,
    buildRecombineToETHCall(
      profile.activeSeriesId,
      firstDollarBalance,
      maximum(ethRecombinePreview.sharesBurned),
      account.address,
      minimum(ethRecombinePreview.collateralOut)
    )
  );
  assertAvailableRecombination("recombineToETH", ethRecombination.simulationData);

  await send(
    deployment.contracts.weth,
    encodeFunctionData({ abi: wethAbi, functionName: "deposit" }),
    amount
  );
  await send(
    deployment.contracts.weth,
    encodeFunctionData({
      abi: wethAbi,
      functionName: "approve",
      args: [deployment.contracts.gateway, amount],
    })
  );
  const wethPreview = await publicClient.readContract({
    address: deployment.contracts.core,
    abi: staticsDollarCoreAbi,
    functionName: "previewDeposit",
    args: [1n, amount],
  });
  await send(
    deployment.contracts.gateway,
    buildDepositWETHCall(
      amount,
      account.address,
      account.address,
      minimum(wethPreview.staticsDollarMinted),
      minimum(wethPreview.sharesMinted)
    )
  );

  const secondDollarBalance = await publicClient.readContract({
    address: deployment.contracts.dollar,
    abi: staticsDollarTokenAbi,
    functionName: "balanceOf",
    args: [account.address],
  });
  await send(
    deployment.contracts.dollar,
    encodeFunctionData({
      abi: staticsDollarTokenAbi,
      functionName: "approve",
      args: [deployment.contracts.gateway, secondDollarBalance],
    })
  );
  const wethRecombinePreview = await publicClient.readContract({
    address: deployment.contracts.core,
    abi: staticsDollarCoreAbi,
    functionName: "previewRecombine",
    args: [profile.activeSeriesId, secondDollarBalance],
  });
  const wethRecombination = await send(
    deployment.contracts.gateway,
    buildRecombineToWETHCall(
      profile.activeSeriesId,
      secondDollarBalance,
      maximum(wethRecombinePreview.sharesBurned),
      account.address,
      minimum(wethRecombinePreview.collateralOut)
    )
  );
  assertAvailableRecombination("recombineToWETH", wethRecombination.simulationData);

  const endingDollar = await publicClient.readContract({
    address: deployment.contracts.dollar,
    abi: staticsDollarTokenAbi,
    functionName: "balanceOf",
    args: [account.address],
  });
  const endingRisk = await publicClient.readContract({
    address: deployment.contracts.risk,
    abi: staticsDollarRiskTokenAbi,
    functionName: "balanceOf",
    args: [account.address, profile.activeSeriesId],
  });
  const endingWeth = await publicClient.readContract({
    address: deployment.contracts.weth,
    abi: wethAbi,
    functionName: "balanceOf",
    args: [account.address],
  });
  if (endingDollar !== 0n || endingRisk !== 0n || endingWeth === 0n) {
    throw new Error("Local Dollar lifecycle did not return to the expected balances.");
  }

  const basketDepositAmount = parseEther("0.01");
  const basketDepositPreview = await publicClient.readContract({
    address: deployment.contracts.core,
    abi: staticsDollarCoreAbi,
    functionName: "previewDeposit",
    args: [1n, basketDepositAmount],
  });
  await send(
    deployment.contracts.gateway,
    buildDepositETHTransaction(
      basketDepositAmount,
      account.address,
      account.address,
      minimum(basketDepositPreview.staticsDollarMinted),
      minimum(basketDepositPreview.sharesMinted)
    ).data,
    basketDepositAmount
  );
  const configuredBasket = await publicClient.readContract({
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "basket",
    args: [fixture.basketId],
  });
  if (
    configuredBasket.assets.length !== 1 ||
    configuredBasket.assets[0].toLowerCase() !== deployment.contracts.dollar.toLowerCase()
  ) {
    throw new Error("Local basket fixture is not backed by the verified Statics Dollar token.");
  }
  const [launchBasketSupply, launchVaultBalance] = await Promise.all([
    publicClient.readContract({
      address: configuredBasket.token,
      abi: basketTokenAbi,
      functionName: "totalSupply",
    }),
    publicClient.readContract({
      address: deployment.contracts.diamond,
      abi: staticsAbi,
      functionName: "vaultBalance",
      args: [fixture.basketId, deployment.contracts.dollar],
    }),
  ]);
  const basketShares = parseEther("1");
  const mintQuote = await publicClient.readContract({
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "quoteMint",
    args: [fixture.basketId, basketShares],
  });
  const mintMaximums = mintQuote.map(maximum);
  await send(
    deployment.contracts.dollar,
    encodeFunctionData({
      abi: staticsDollarTokenAbi,
      functionName: "approve",
      args: [deployment.contracts.diamond, mintMaximums[0]],
    })
  );
  const exactAllowance = await publicClient.readContract({
    address: deployment.contracts.dollar,
    abi: staticsDollarTokenAbi,
    functionName: "allowance",
    args: [account.address, deployment.contracts.diamond],
  });
  if (exactAllowance !== mintMaximums[0]) {
    throw new Error("Local basket lifecycle did not establish the exact bounded allowance.");
  }
  const mintResult = await send(
    deployment.contracts.diamond,
    buildMintCall(fixture.basketId, basketShares, account.address, mintMaximums)
  );
  if (!mintResult.simulationData) throw new Error("Basket mint simulation returned no result.");
  const simulatedMintAmounts = decodeFunctionResult({
    abi: staticsAbi,
    functionName: "mint",
    data: mintResult.simulationData,
  });
  if (simulatedMintAmounts.length !== 1 || simulatedMintAmounts[0] === 0n) {
    throw new Error("Basket mint simulation did not prove a nonzero constituent transfer.");
  }
  const mintedBasketBalance = await publicClient.readContract({
    address: configuredBasket.token,
    abi: basketTokenAbi,
    functionName: "balanceOf",
    args: [account.address],
  });
  if (mintedBasketBalance !== basketShares) {
    throw new Error("Confirmed basket mint did not produce the expected BasketToken balance.");
  }
  const redeemQuote = await publicClient.readContract({
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "quoteRedeem",
    args: [fixture.basketId, mintedBasketBalance],
  });
  const redeemMinimums = redeemQuote.map(minimum);
  const redeemResult = await send(
    deployment.contracts.diamond,
    buildRedeemCall(fixture.basketId, mintedBasketBalance, account.address, redeemMinimums)
  );
  if (!redeemResult.simulationData) {
    throw new Error("Basket redemption simulation returned no result.");
  }
  const simulatedRedeemAmounts = decodeFunctionResult({
    abi: staticsAbi,
    functionName: "redeem",
    data: redeemResult.simulationData,
  });
  if (simulatedRedeemAmounts.length !== 1 || simulatedRedeemAmounts[0] === 0n) {
    throw new Error("Basket redemption simulation did not prove a nonzero constituent output.");
  }
  const [endingBasketBalance, endingBasketSupply, endingVaultBalance] = await Promise.all([
    publicClient.readContract({
      address: configuredBasket.token,
      abi: basketTokenAbi,
      functionName: "balanceOf",
      args: [account.address],
    }),
    publicClient.readContract({
      address: configuredBasket.token,
      abi: basketTokenAbi,
      functionName: "totalSupply",
    }),
    publicClient.readContract({
      address: deployment.contracts.diamond,
      abi: staticsAbi,
      functionName: "vaultBalance",
      args: [fixture.basketId, deployment.contracts.dollar],
    }),
  ]);
  if (
    endingBasketBalance !== 0n ||
    endingBasketSupply !== launchBasketSupply ||
    endingVaultBalance !== launchVaultBalance
  ) {
    throw new Error("Basket redemption did not restore the canonical launch baseline.");
  }

  const readStatics = (functionName, ...args) =>
    publicClient.readContract({
      address: deployment.contracts.diamond,
      abi: staticsAbi,
      functionName,
      args,
    });
  const readCredit = (functionName, ...args) =>
    publicClient.readContract({
      address: deployment.contracts.diamond,
      abi: staticsWalletCreditAbi,
      functionName,
      args,
    });
  const readHolder = (functionName, ...args) =>
    publicClient.readContract({
      address: deployment.contracts.diamond,
      abi: staticsBasketHolderRewardsAbi,
      functionName,
      args,
    });
  const readWalletToken = (functionName, ...args) =>
    publicClient.readContract({
      address: configuredBasket.token,
      abi: staticsBasketWalletTokenAbi,
      functionName,
      args,
    });
  const readWalletShares = async () => {
    const [balance, locked, spendable] = await Promise.all([
      balanceOf(configuredBasket.token),
      readWalletToken("lockedBalanceOf", account.address),
      readWalletToken("spendableBalanceOf", account.address),
    ]);
    assert.equal(balance, locked + spendable);
    return { balance, locked, spendable };
  };
  const balanceOf = (token, wallet = account.address) =>
    publicClient.readContract({
      address: token,
      abi: basketTokenAbi,
      functionName: "balanceOf",
      args: [wallet],
    });
  const approve = (asset, spender, amount, client = walletClient) =>
    send(
      asset,
      encodeFunctionData({ abi: basketTokenAbi, functionName: "approve", args: [spender, amount] }),
      0n,
      client
    );
  const mintWalletShares = async (basketId, asset, shares) => {
    const [required] = await readStatics("quoteMint", basketId, shares);
    await approve(asset, deployment.contracts.diamond, maximum(required));
    return send(
      deployment.contracts.diamond,
      buildMintCall(basketId, shares, account.address, [maximum(required)])
    );
  };
  const walletLoans = async (borrower = account.address) =>
    discoverWalletLoanIds(
      publicClient,
      deployment.contracts.diamond,
      borrower,
      fixture.receipt.blockNumber,
      await publicClient.getBlockNumber({ cacheTime: 0 })
    );

  const nextPositionBeforeCredit = await readStatics("nextPositionId");
  const walletCollateralShares = parseEther("0.2");
  await mintWalletShares(fixture.basketId, deployment.contracts.dollar, walletCollateralShares);
  assert.deepEqual(await readWalletShares(), {
    balance: walletCollateralShares,
    locked: 0n,
    spendable: walletCollateralShares,
  });
  assert.equal(
    await publicClient.readContract({
      address: configuredBasket.token,
      abi: basketTokenAbi,
      functionName: "allowance",
      args: [account.address, deployment.contracts.diamond],
    }),
    0n
  );
  const rewardLedger = await readWalletToken("rewardLedger");
  const readWalletEligibility = () =>
    publicClient.readContract({
      address: rewardLedger,
      abi: staticsBasketRewardLedgerAbi,
      functionName: "walletEligibility",
      args: [account.address],
    });
  const [eligibleBefore, pendingBefore, , eligibleAt] = await readWalletEligibility();
  assert.equal(eligibleBefore, 0n);
  assert.equal(pendingBefore, walletCollateralShares);
  assert.ok(eligibleAt > Number((await publicClient.getBlock()).timestamp));
  assert.equal(
    await readHolder(
      "basketHolderEarned",
      fixture.basketId,
      account.address,
      deployment.contracts.dollar
    ),
    0n
  );

  const borrowShares = parseEther("0.08");
  const borrowQuote = await readCredit("quoteBorrow", fixture.basketId, borrowShares);
  const principalBalanceBefore = await publicClient.readContract({
    address: deployment.contracts.dollar,
    abi: staticsDollarTokenAbi,
    functionName: "balanceOf",
    args: [account.address],
  });
  const firstBorrow = await send(
    deployment.contracts.diamond,
    buildBorrowCall(fixture.basketId, borrowShares, account.address)
  );
  if (!firstBorrow.simulationData) {
    throw new Error("Loan origination simulation returned no loan result.");
  }
  const [firstLoanId, simulatedPrincipals] = decodeFunctionResult({
    abi: staticsWalletCreditAbi,
    functionName: "borrow",
    data: firstBorrow.simulationData,
  });
  if (
    simulatedPrincipals.length !== borrowQuote.principals.length ||
    simulatedPrincipals.some((amount, index) => amount !== borrowQuote.principals[index])
  ) {
    throw new Error("Loan origination simulation did not match the authoritative borrow quote.");
  }
  const originatedEvents = parseEventLogs({
    abi: staticsWalletCreditAbi,
    eventName: "LoanOriginated",
    logs: firstBorrow.receipt.logs,
    strict: true,
  });
  if (
    !originatedEvents.some(
      (event) =>
        event.args.loanId === firstLoanId &&
        event.args.borrower.toLowerCase() === account.address.toLowerCase() &&
        event.args.basketId === fixture.basketId
    )
  ) {
    throw new Error("Confirmed loan origination did not emit its indexed lifecycle event.");
  }
  const [firstLoan, firstWalletShares, principalBalanceAfter] = await Promise.all([
    readCredit("loan", firstLoanId),
    readWalletShares(),
    publicClient.readContract({
      address: deployment.contracts.dollar,
      abi: staticsDollarTokenAbi,
      functionName: "balanceOf",
      args: [account.address],
    }),
  ]);
  if (
    firstLoan.collateralShares !== borrowQuote.collateralShares ||
    firstLoan.borrower.toLowerCase() !== account.address.toLowerCase() ||
    firstWalletShares.locked !== borrowQuote.collateralShares ||
    firstWalletShares.balance !== walletCollateralShares - borrowQuote.feeShares ||
    principalBalanceAfter !== principalBalanceBefore + borrowQuote.principals[0]
  ) {
    throw new Error("Confirmed loan state, locked collateral, or principal receipt was incorrect.");
  }

  assert.deepEqual(await walletLoans(), [firstLoanId]);
  assert.deepEqual(await walletLoans(recoveryAccount.address), []);
  assert.equal(await readStatics("nextPositionId"), nextPositionBeforeCredit);

  const lockedRedemption = firstWalletShares.spendable + 1n;
  const lockedRedeemQuote = await readStatics("quoteRedeem", fixture.basketId, lockedRedemption);
  const lockedRedeemError = encodeErrorResult({
    abi: parseAbi([
      "error InsufficientSpendableBalance(address account,uint256 requested,uint256 available)",
    ]),
    errorName: "InsufficientSpendableBalance",
    args: [account.address, lockedRedemption, firstWalletShares.spendable],
  });
  await assert.rejects(
    publicClient.call({
      account: account.address,
      to: deployment.contracts.diamond,
      data: buildRedeemCall(fixture.basketId, lockedRedemption, account.address, lockedRedeemQuote),
    }),
    (error) => {
      const data = error.walk?.()?.data;
      return (typeof data === "object" ? data?.data : data) === lockedRedeemError;
    }
  );
  const [, pendingWhileLocked, , lockedEligibleAt] = await readWalletEligibility();
  assert.equal(pendingWhileLocked, firstWalletShares.balance);
  await publicClient.request({ method: "evm_setNextBlockTimestamp", params: [lockedEligibleAt] });
  await publicClient.request({ method: "evm_mine" });
  const [eligibleWhileLocked, unvestedWhileLocked] = await readWalletEligibility();
  assert.equal(eligibleWhileLocked, firstWalletShares.balance);
  assert.equal(unvestedWhileLocked, 0n);
  assert.equal((await readWalletShares()).locked, firstWalletShares.locked);

  const extensionQuote = await readCredit("quoteExtension", firstLoanId);
  if (extensionQuote[1].length !== 1 || extensionQuote[1][0] === 0n) {
    throw new Error("Local extension quote did not return one nonzero exact fee.");
  }
  await send(
    deployment.contracts.dollar,
    encodeFunctionData({
      abi: staticsDollarTokenAbi,
      functionName: "approve",
      args: [deployment.contracts.diamond, extensionQuote[1][0]],
    })
  );
  const extensionAllowance = await publicClient.readContract({
    address: deployment.contracts.dollar,
    abi: staticsDollarTokenAbi,
    functionName: "allowance",
    args: [account.address, deployment.contracts.diamond],
  });
  if (extensionAllowance !== extensionQuote[1][0]) {
    throw new Error("Loan extension did not establish the exact quoted fee allowance.");
  }
  const extensionResult = await send(
    deployment.contracts.diamond,
    buildExtendCall(firstLoanId, extensionQuote[1])
  );
  const extendedEvents = parseEventLogs({
    abi: staticsWalletCreditAbi,
    eventName: "LoanExtended",
    logs: extensionResult.receipt.logs,
    strict: true,
  });
  const extendedLoan = await readCredit("loan", firstLoanId);
  if (
    extendedEvents.length !== 1 ||
    extendedLoan.maturity !== firstLoan.maturity + configuredBasket.loanDuration ||
    extendedLoan.principals.some((principal, index) => principal !== firstLoan.principals[index])
  ) {
    throw new Error("Loan extension did not preserve principals and add one configured duration.");
  }

  const repayAmount = extendedLoan.principals[0];
  await send(
    deployment.contracts.dollar,
    encodeFunctionData({
      abi: erc20Abi,
      functionName: "transfer",
      args: [recoveryAccount.address, repayAmount],
    })
  );
  await approve(
    deployment.contracts.dollar,
    deployment.contracts.diamond,
    repayAmount,
    recoveryWalletClient
  );
  const repayAllowance = await publicClient.readContract({
    address: deployment.contracts.dollar,
    abi: staticsDollarTokenAbi,
    functionName: "allowance",
    args: [recoveryAccount.address, deployment.contracts.diamond],
  });
  assert.equal(repayAllowance, repayAmount);
  const payerBalanceBeforeRepay = await balanceOf(
    deployment.contracts.dollar,
    recoveryAccount.address
  );
  const repayResult = await send(
    deployment.contracts.diamond,
    buildRepayCall(firstLoanId),
    0n,
    recoveryWalletClient
  );
  const repaidEvents = parseEventLogs({
    abi: staticsWalletCreditAbi,
    eventName: "LoanRepaid",
    logs: repayResult.receipt.logs,
    strict: true,
  });
  const repaidLoan = await readCredit("loan", firstLoanId)
    .then(() => true)
    .catch(() => false);
  const repaidWallet = await readWalletShares();
  if (
    repaidLoan ||
    repaidEvents.length !== 1 ||
    repaidEvents[0].args.borrower.toLowerCase() !== account.address.toLowerCase() ||
    repaidEvents[0].args.payer.toLowerCase() !== recoveryAccount.address.toLowerCase() ||
    repaidWallet.locked !== 0n ||
    repaidWallet.balance !== walletCollateralShares - borrowQuote.feeShares
  ) {
    throw new Error("Third-party repayment did not delete the wallet loan and unlock its shares.");
  }
  assert.equal(
    payerBalanceBeforeRepay -
      (await balanceOf(deployment.contracts.dollar, recoveryAccount.address)),
    repayAmount
  );
  assert.equal(
    await readCredit("outstandingPrincipal", fixture.basketId, deployment.contracts.dollar),
    0n
  );
  assert.deepEqual(await walletLoans(), []);

  const recoveryBorrowQuote = await readCredit("quoteBorrow", fixture.basketId, borrowShares);
  const secondBorrow = await send(
    deployment.contracts.diamond,
    buildBorrowCall(fixture.basketId, borrowShares, account.address)
  );
  if (!secondBorrow.simulationData) {
    throw new Error("Recovery-loan simulation returned no loan result.");
  }
  const [secondLoanId] = decodeFunctionResult({
    abi: staticsWalletCreditAbi,
    functionName: "borrow",
    data: secondBorrow.simulationData,
  });
  const recoveryQuote = await readCredit("quoteRecovery", secondLoanId);
  await publicClient.request({
    method: "evm_setNextBlockTimestamp",
    params: [Number(recoveryQuote.recoverableAt) + 1],
  });
  await publicClient.request({ method: "evm_mine" });
  const [callerBalanceBefore, treasuryBefore, recoveryCollateralBefore] = await Promise.all([
    publicClient.readContract({
      address: deployment.contracts.dollar,
      abi: staticsDollarTokenAbi,
      functionName: "balanceOf",
      args: [recoveryAccount.address],
    }),
    publicClient.readContract({
      address: deployment.contracts.diamond,
      abi: staticsAbi,
      functionName: "treasuryAccrued",
      args: [deployment.contracts.dollar],
    }),
    readWalletShares(),
  ]);
  const { receipt: recoveryReceipt } = await send(
    deployment.contracts.diamond,
    buildRecoverCall(secondLoanId),
    0n,
    recoveryWalletClient
  );
  const recoveredEvents = parseEventLogs({
    abi: staticsWalletCreditAbi,
    eventName: "LoanRecovered",
    logs: recoveryReceipt.logs,
    strict: true,
  });
  const recoveredLoan = await readCredit("loan", secondLoanId)
    .then(() => true)
    .catch(() => false);
  const [callerBalanceAfter, treasuryAfter, recoveryCollateralAfter, outstandingAfter] =
    await Promise.all([
      publicClient.readContract({
        address: deployment.contracts.dollar,
        abi: staticsDollarTokenAbi,
        functionName: "balanceOf",
        args: [recoveryAccount.address],
      }),
      publicClient.readContract({
        address: deployment.contracts.diamond,
        abi: staticsAbi,
        functionName: "treasuryAccrued",
        args: [deployment.contracts.dollar],
      }),
      readWalletShares(),
      readCredit("outstandingPrincipal", fixture.basketId, deployment.contracts.dollar),
    ]);
  if (
    recoveredLoan ||
    recoveredEvents.length !== 1 ||
    recoveredEvents[0].args.borrower.toLowerCase() !== account.address.toLowerCase() ||
    recoveredEvents[0].args.burnedShares !== recoveryQuote.burnShares ||
    recoveredEvents[0].args.caller.toLowerCase() !== recoveryAccount.address.toLowerCase() ||
    callerBalanceAfter !== callerBalanceBefore + recoveryQuote.callerAmounts[0] ||
    treasuryAfter !== treasuryBefore + recoveryQuote.protocolAmounts[0] ||
    outstandingAfter !== 0n ||
    recoveryCollateralAfter.locked !==
      recoveryCollateralBefore.locked - recoveryBorrowQuote.collateralShares ||
    recoveryCollateralAfter.balance !== recoveryCollateralBefore.balance - recoveryQuote.burnShares
  ) {
    throw new Error(
      "Permissionless recovery did not delete the loan and distribute its bounded penalty."
    );
  }

  assert.deepEqual(await walletLoans(), []);
  assert.equal(await readStatics("nextPositionId"), nextPositionBeforeCredit);

  const createGaugePosition = await send(
    deployment.contracts.diamond,
    buildCreatePositionCall(account.address),
    positionCreationFee
  );
  assert.ok(createGaugePosition.simulationData);
  const gaugePositionId = decodeFunctionResult({
    abi: staticsAbi,
    functionName: "createPosition",
    data: createGaugePosition.simulationData,
  });
  assert.equal(
    (await readStatics("ownerOf", gaugePositionId)).toLowerCase(),
    account.address.toLowerCase()
  );
  assert.equal(await readStatics("activeLegCount", gaugePositionId), 0n);

  const canonicalPool = await publicClient.readContract({
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "canonicalPool",
    args: [fixture.basketId, deployment.contracts.dollar],
  });
  const poolKey = {
    currency0: canonicalPool.currency0,
    currency1: canonicalPool.currency1,
    fee: canonicalPool.lpFee,
    tickSpacing: canonicalPool.tickSpacing,
    hooks: canonicalPool.hook,
  };
  const slot0 = await publicClient.readContract({
    address: deployment.liquidity.contracts.stateView,
    abi: v4StateViewReadAbi,
    functionName: "getSlot0",
    args: [canonicalPool.poolId],
  });
  const lpBasketShares = parseEther("0.02");
  const lpBasketQuote = await publicClient.readContract({
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "quoteMint",
    args: [fixture.basketId, lpBasketShares],
  });
  await send(
    deployment.contracts.dollar,
    encodeFunctionData({
      abi: staticsDollarTokenAbi,
      functionName: "approve",
      args: [deployment.contracts.diamond, maximum(lpBasketQuote[0])],
    })
  );
  await send(
    deployment.contracts.diamond,
    buildMintCall(fixture.basketId, lpBasketShares, account.address, lpBasketQuote.map(maximum))
  );
  const poolTokens = [
    canonicalPool.currency0.toLowerCase() === configuredBasket.token.toLowerCase()
      ? configuredBasket.token
      : deployment.contracts.dollar,
    canonicalPool.currency1.toLowerCase() === configuredBasket.token.toLowerCase()
      ? configuredBasket.token
      : deployment.contracts.dollar,
  ];
  const walletLpMaximums = [parseEther("0.005"), parseEther("0.005")];
  const [lpTickLower, lpTickUpper] = fullRange(canonicalPool.tickSpacing);
  const walletLpLiquidity =
    (maximumLiquidityForAmounts(
      slot0[0],
      lpTickLower,
      lpTickUpper,
      walletLpMaximums[0],
      walletLpMaximums[1]
    ) *
      9_950n) /
    BPS;
  const permitExpiration = Number((await publicClient.getBlock()).timestamp) + 3_600;
  for (let index = 0; index < poolTokens.length; index += 1) {
    await send(
      poolTokens[index],
      encodeFunctionData({
        abi: basketTokenAbi,
        functionName: "approve",
        args: [deployment.liquidity.contracts.permit2, walletLpMaximums[index]],
      })
    );
    await send(
      deployment.liquidity.contracts.permit2,
      buildPermit2ApproveCall(
        poolTokens[index],
        deployment.liquidity.contracts.positionManager,
        walletLpMaximums[index],
        permitExpiration
      )
    );
    const permitAllowance = await publicClient.readContract({
      address: deployment.liquidity.contracts.permit2,
      abi: permit2AllowanceAbi,
      functionName: "allowance",
      args: [account.address, poolTokens[index], deployment.liquidity.contracts.positionManager],
    });
    if (permitAllowance[0] !== walletLpMaximums[index] || permitAllowance[1] !== permitExpiration) {
      throw new Error("Local LP creation did not establish its bounded Permit2 allowance.");
    }
  }
  const walletLpTokenId = await publicClient.readContract({
    address: deployment.liquidity.contracts.positionManager,
    abi: v4PositionManagerReadAbi,
    functionName: "nextTokenId",
  });
  await send(
    deployment.liquidity.contracts.positionManager,
    buildMintV4PositionCall({
      poolKey,
      tickLower: lpTickLower,
      tickUpper: lpTickUpper,
      liquidity: walletLpLiquidity,
      amount0Max: walletLpMaximums[0],
      amount1Max: walletLpMaximums[1],
      recipient: account.address,
      deadline: BigInt(permitExpiration),
    })
  );
  const [walletLpOwner, walletLpAmount] = await Promise.all([
    publicClient.readContract({
      address: deployment.liquidity.contracts.positionManager,
      abi: v4PositionManagerReadAbi,
      functionName: "ownerOf",
      args: [walletLpTokenId],
    }),
    publicClient.readContract({
      address: deployment.liquidity.contracts.positionManager,
      abi: v4PositionManagerReadAbi,
      functionName: "getPositionLiquidity",
      args: [walletLpTokenId],
    }),
  ]);
  if (
    walletLpOwner.toLowerCase() !== account.address.toLowerCase() ||
    walletLpAmount !== walletLpLiquidity
  ) {
    throw new Error("Wallet-funded PositionManager NFT did not match its reviewed liquidity.");
  }

  const readGauge = (functionName, ...args) =>
    publicClient.readContract({
      address: deployment.contracts.diamond,
      abi: staticsRangeGaugeAbi,
      functionName,
      args,
    });
  const gaugePoolId = canonicalPool.poolId;
  const gaugeManager = deployment.liquidity.contracts.liquidityManager;
  await send(
    deployment.liquidity.contracts.positionManager,
    buildApproveV4PositionCall(gaugeManager, walletLpTokenId)
  );
  const attached = await send(
    deployment.contracts.diamond,
    buildAttachRangeLiquidityCall(gaugePositionId, gaugePoolId, walletLpTokenId)
  );
  const [attachedEvent] = parseEventLogs({
    abi: staticsRangeGaugeAbi,
    eventName: "ManagedLiquidityAttached",
    logs: attached.receipt.logs,
    strict: true,
  });
  assert.equal(attachedEvent?.args.posmTokenId, walletLpTokenId);
  assert.equal(attachedEvent.args.manager.toLowerCase(), gaugeManager.toLowerCase());
  const gaugeLeg = await readGauge("lpLeg", gaugePositionId, gaugePoolId);
  assert.equal(gaugeLeg.posmTokenId, walletLpTokenId);
  assert.equal(gaugeLeg.liquidity, walletLpLiquidity);
  const [gaugePools] = await readGauge("positionGaugePools", gaugePositionId, 0n, 1n);
  assert.deepEqual(gaugePools, [gaugePoolId]);
  const increaseMaximums = [parseEther("0.002"), parseEther("0.002")];
  const increaseLiquidity =
    (maximumLiquidityForAmounts(
      slot0[0],
      lpTickLower,
      lpTickUpper,
      increaseMaximums[0],
      increaseMaximums[1]
    ) *
      9_950n) /
    BPS;
  for (let index = 0; index < poolTokens.length; index += 1) {
    await send(
      poolTokens[index],
      encodeFunctionData({
        abi: basketTokenAbi,
        functionName: "approve",
        args: [deployment.contracts.diamond, increaseMaximums[index]],
      })
    );
  }
  const increaseResult = await send(
    deployment.contracts.diamond,
    buildIncreaseRangeLiquidityCall(gaugePositionId, gaugePoolId, {
      liquidity: increaseLiquidity,
      amount0Maximum: increaseMaximums[0],
      amount1Maximum: increaseMaximums[1],
      deadline: BigInt(permitExpiration),
    })
  );
  const increasedEvents = parseEventLogs({
    abi: staticsRangeGaugeAbi,
    eventName: "ManagedLiquidityChanged",
    logs: increaseResult.receipt.logs,
    strict: true,
  });
  const increasedLiquidity = await publicClient.readContract({
    address: deployment.liquidity.contracts.positionManager,
    abi: v4PositionManagerReadAbi,
    functionName: "getPositionLiquidity",
    args: [walletLpTokenId],
  });
  if (
    increasedEvents.length !== 1 ||
    increasedLiquidity !== walletLpLiquidity + increaseLiquidity
  ) {
    throw new Error("Staked LP NFT increase did not update its real PositionManager liquidity.");
  }
  // Local-only v4-core harness: production users swap through a venue router, but the
  // rehearsal needs one real PoolManager swap to prove fee accrual without external state.
  const swapArtifact = JSON.parse(
    readFileSync(resolve(protocolRoot, "out/PoolSwapTest.sol/PoolSwapTest.json"), "utf8")
  );
  const swapRouterHash = await walletClient.deployContract({
    abi: swapArtifact.abi,
    bytecode: swapArtifact.bytecode.object,
    args: [deployment.liquidity.contracts.poolManager],
  });
  const swapRouterReceipt = await publicClient.waitForTransactionReceipt({
    hash: swapRouterHash,
  });
  if (swapRouterReceipt.status !== "success" || !swapRouterReceipt.contractAddress) {
    throw new Error("Ephemeral v4 swap rehearsal router did not deploy.");
  }
  const swapAmount = parseEther("0.000001");
  await send(
    poolTokens[0],
    encodeFunctionData({
      abi: basketTokenAbi,
      functionName: "approve",
      args: [swapRouterReceipt.contractAddress, swapAmount],
    })
  );
  await send(
    swapRouterReceipt.contractAddress,
    encodeFunctionData({
      abi: swapArtifact.abi,
      functionName: "swap",
      args: [
        poolKey,
        {
          zeroForOne: true,
          amountSpecified: -swapAmount,
          sqrtPriceLimitX96: 4_295_128_740n,
        },
        { takeClaims: false, settleUsingBurn: false },
        "0x",
      ],
    })
  );
  const nativeLpFees = await readGauge("previewNativeLpFees", gaugePositionId, gaugePoolId);
  assert.ok(nativeLpFees.some((amount) => amount > 0n));
  const feeBalancesBefore = await Promise.all(poolTokens.map((token) => balanceOf(token)));
  const collected = await send(
    deployment.contracts.diamond,
    buildCollectRangeNativeFeesCall(
      gaugePositionId,
      gaugePoolId,
      ...nativeLpFees.map(minimum),
      BigInt(permitExpiration)
    )
  );
  const [feeEvent] = parseEventLogs({
    abi: staticsRangeGaugeAbi,
    eventName: "ManagedLiquidityFeesCollected",
    logs: collected.receipt.logs,
    strict: true,
  });
  assert.equal(feeEvent?.args.posmTokenId, walletLpTokenId);
  const feeBalancesAfter = await Promise.all(poolTokens.map((token) => balanceOf(token)));
  assert.deepEqual(
    feeBalancesAfter.map((balance, i) => balance - feeBalancesBefore[i]),
    [feeEvent.args.amount0, feeEvent.args.amount1]
  );

  const lpRewardAsset = deployment.contracts.dollar;
  await send(
    deployment.contracts.diamond,
    buildSetGaugeRewardAssetAllowedCall(lpRewardAsset, true)
  );
  const appended = await send(
    deployment.contracts.diamond,
    buildAppendPoolRewardAssetCall(gaugePoolId, lpRewardAsset)
  );
  const [slotEvent] = parseEventLogs({
    abi: staticsRangeGaugeAbi,
    eventName: "PoolRewardAssetAppended",
    logs: appended.receipt.logs,
    strict: true,
  });
  assert.equal(slotEvent?.args.poolId, gaugePoolId);
  assert.ok(slotEvent.args.slot > 0);
  const rewardSlot = slotEvent.args.slot;
  const lpFunding = parseEther("0.01");
  await approve(lpRewardAsset, deployment.contracts.diamond, lpFunding);
  await send(
    deployment.contracts.diamond,
    buildFundPoolRewardCall(gaugePoolId, rewardSlot, lpFunding, 60n, 0)
  );
  await publicClient.request({ method: "evm_increaseTime", params: [60] });
  await publicClient.request({ method: "evm_mine" });
  const previewLpRewards = () => readGauge("previewLpRewards", gaugePositionId, gaugePoolId);
  const pendingLpReward = (await previewLpRewards()).amounts[rewardSlot];
  assert.ok(pendingLpReward > 0n);
  const lpRewardBalance = await balanceOf(lpRewardAsset);
  const claimedLp = await send(
    deployment.contracts.diamond,
    buildClaimRangeLpRewardsCall(
      gaugePositionId,
      gaugePoolId,
      [rewardSlot],
      [pendingLpReward],
      account.address
    )
  );
  const [claimedLpEvent] = parseEventLogs({
    abi: staticsRangeGaugeAbi,
    eventName: "LpRewardsClaimed",
    logs: claimedLp.receipt.logs,
    strict: true,
  });
  assert.equal(claimedLpEvent?.args.slot, rewardSlot);
  assert.ok(claimedLpEvent.args.received >= pendingLpReward);
  assert.equal((await balanceOf(lpRewardAsset)) - lpRewardBalance, claimedLpEvent.args.received);

  const principalBeforeExit = await Promise.all(poolTokens.map((token) => balanceOf(token)));
  const gaugeExit = await send(
    deployment.contracts.diamond,
    buildExitRangeLiquidityCall(gaugePositionId, gaugePoolId, 0n, 0n, BigInt(permitExpiration))
  );
  const [exitEvent] = parseEventLogs({
    abi: staticsRangeGaugeAbi,
    eventName: "ManagedLiquidityExited",
    logs: gaugeExit.receipt.logs,
    strict: true,
  });
  assert.equal(exitEvent?.args.posmTokenId, walletLpTokenId);
  const principalAfterExit = await Promise.all(poolTokens.map((token) => balanceOf(token)));
  assert.ok(principalAfterExit.every((balance, i) => balance > principalBeforeExit[i]));
  const exitedGaugeLeg = await readGauge("lpLeg", gaugePositionId, gaugePoolId);
  assert.equal(exitedGaugeLeg.liquidity, 0n);
  await assert.rejects(
    publicClient.readContract({
      address: deployment.liquidity.contracts.positionManager,
      abi: v4PositionManagerReadAbi,
      functionName: "ownerOf",
      args: [walletLpTokenId],
    })
  );
  const lastLpReward = (await previewLpRewards()).amounts[rewardSlot];
  if (lastLpReward > 0n) {
    await send(
      deployment.contracts.diamond,
      buildClaimRangeLpRewardsCall(
        gaugePositionId,
        gaugePoolId,
        [rewardSlot],
        [lastLpReward],
        account.address
      )
    );
  }
  assert.equal(await readStatics("activeLegCount", gaugePositionId), 0n);
  await send(deployment.contracts.diamond, buildClosePositionCall(gaugePositionId));
  await assert.rejects(readStatics("ownerOf", gaugePositionId));

  const combinedShares = parseEther("0.04");
  const [currentSqrtPrice] = await publicClient.readContract({
    address: deployment.liquidity.contracts.stateView,
    abi: v4StateViewReadAbi,
    functionName: "getSlot0",
    args: [gaugePoolId],
  });
  const walletBeforeCombined = await readWalletShares();
  const combinedLiquidity =
    (maximumLiquidityForAmounts(
      currentSqrtPrice,
      lpTickLower,
      lpTickUpper,
      parseEther("0.002"),
      parseEther("0.002")
    ) *
      9_500n) /
    BPS;
  const combinedBasketSupply = await publicClient.readContract({
    address: configuredBasket.token,
    abi: basketTokenAbi,
    functionName: "totalSupply",
  });
  const combinedSnapshot = {
    basketId: fixture.basketId,
    basketToken: configuredBasket.token,
    status: BasketStatus.Active,
    totalSupply: combinedBasketSupply,
    mintFeeTiers: configuredBasket.mintFeeTiers,
    redemptionFeeTiers: configuredBasket.redemptionFeeTiers,
    originationFeeBps: BigInt(configuredBasket.originationFeeBps),
    extensionFeeBps: BigInt(configuredBasket.extensionFeeBps),
    recoveryPenaltyBps: BigInt(configuredBasket.recoveryPenaltyBps),
    ltvBps: BigInt(configuredBasket.ltvBps),
    constituents: [
      {
        asset: deployment.contracts.dollar,
        bundleAmount: configuredBasket.bundleAmounts[0],
        vaultBalance: await publicClient.readContract({
          address: deployment.contracts.diamond,
          abi: staticsAbi,
          functionName: "vaultBalance",
          args: [fixture.basketId, deployment.contracts.dollar],
        }),
      },
    ],
  };
  const combinedDeadline = BigInt(permitExpiration);
  const combinedQuote = quoteBorrowAndProvideLiquidity(
    combinedSnapshot,
    combinedShares,
    [
      {
        asset: deployment.contracts.dollar,
        currency0: canonicalPool.currency0,
        currency1: canonicalPool.currency1,
        sqrtPriceX96: currentSqrtPrice,
        tickLower: lpTickLower,
        tickUpper: lpTickUpper,
        liquidity: combinedLiquidity,
        deadline: combinedDeadline,
      },
    ],
    50n
  );
  const combinedResult = await send(
    deployment.contracts.diamond,
    buildBorrowAndProvideLiquidityCall(
      fixture.basketId,
      combinedShares,
      combinedQuote.pools,
      recoveryAccount.address
    )
  );
  if (!combinedResult.simulationData) {
    throw new Error("Borrow-to-liquidity simulation returned no result.");
  }
  const [combinedLoanId, combinedTokenIds] = decodeFunctionResult({
    abi: staticsWalletCreditAbi,
    functionName: "borrowAndProvideLiquidity",
    data: combinedResult.simulationData,
  });
  assert.equal(combinedTokenIds.length, 1);
  const [combinedLoan, combinedLpOwner] = await Promise.all([
    readCredit("loan", combinedLoanId),
    publicClient.readContract({
      address: deployment.liquidity.contracts.positionManager,
      abi: v4PositionManagerReadAbi,
      functionName: "ownerOf",
      args: [combinedTokenIds[0]],
    }),
  ]);
  if (
    combinedLoan.borrower.toLowerCase() !== account.address.toLowerCase() ||
    combinedLoan.collateralShares !== combinedQuote.borrow.collateralShares ||
    combinedLpOwner.toLowerCase() !== recoveryAccount.address.toLowerCase()
  ) {
    throw new Error(
      "Atomic borrow-to-liquidity did not create its verified loan and wallet LP NFT."
    );
  }
  const [provided] = parseEventLogs({
    abi: staticsWalletCreditAbi,
    eventName: "BorrowedLiquidityProvided",
    logs: combinedResult.receipt.logs,
    strict: true,
  });
  assert.equal(provided?.args.loanId, combinedLoanId);
  assert.equal(provided.args.borrower.toLowerCase(), account.address.toLowerCase());
  assert.equal(provided.args.lpRecipient.toLowerCase(), recoveryAccount.address.toLowerCase());
  assert.deepEqual(await walletLoans(), [combinedLoanId]);
  assert.equal(
    (await readWalletShares()).locked,
    walletBeforeCombined.locked + combinedLoan.collateralShares
  );
  await send(
    deployment.contracts.dollar,
    encodeFunctionData({
      abi: staticsDollarTokenAbi,
      functionName: "approve",
      args: [deployment.contracts.diamond, combinedLoan.principals[0]],
    })
  );
  await send(deployment.contracts.diamond, buildRepayCall(combinedLoanId));
  assert.equal((await readWalletShares()).locked, walletBeforeCombined.locked);
  assert.deepEqual(await walletLoans(), []);

  const holderAsset = deployment.contracts.dollar;
  const holderEarned = () =>
    readHolder("basketHolderEarned", fixture.basketId, account.address, holderAsset);
  const holderReserve = () =>
    readHolder("basketHolderRewardReserve", fixture.basketId, holderAsset);
  const [matureShares] = await readWalletEligibility();
  assert.ok(matureShares > 0n);
  const earnedBeforeMint = await holderEarned();
  await mintWalletShares(fixture.basketId, holderAsset, parseEther("0.1"));
  assert.ok((await holderEarned()) > earnedBeforeMint);
  const holderFunding = parseEther("0.01");
  await approve(holderAsset, deployment.contracts.diamond, holderFunding);
  const funding = await send(
    deployment.contracts.diamond,
    buildFundBasketHolderRewardsCall(fixture.basketId, holderAsset, holderFunding)
  );
  const [fundedEvent] = parseEventLogs({
    abi: staticsBasketHolderRewardsAbi,
    eventName: "BasketHolderRewardsFunded",
    logs: funding.receipt.logs,
    strict: true,
  });
  assert.equal(fundedEvent?.args.amount, holderFunding);
  assert.equal(fundedEvent.args.funder.toLowerCase(), account.address.toLowerCase());

  const walletBeforeExit = await readWalletShares();
  const walletExitQuote = await readStatics(
    "quoteRedeem",
    fixture.basketId,
    walletBeforeExit.spendable
  );
  const walletEarnedBeforeExit = await holderEarned();
  await send(
    deployment.contracts.diamond,
    buildRedeemCall(
      fixture.basketId,
      walletBeforeExit.spendable,
      account.address,
      walletExitQuote.map(minimum)
    )
  );
  assert.equal((await readWalletShares()).balance, 0n);
  const walletCredit = await holderEarned();
  assert.ok(walletCredit >= walletEarnedBeforeExit && walletCredit > 0n);

  await send(deployment.contracts.diamond, buildSetBasketHolderThirdPartyClaimsAllowedCall(false));
  assert.equal(await readHolder("basketHolderThirdPartyClaimsAllowed", account.address), false);
  const claimFor = buildClaimBasketHolderRewardForCall(
    fixture.basketId,
    account.address,
    holderAsset
  );
  await assert.rejects(
    publicClient.call({
      account: recoveryAccount.address,
      to: deployment.contracts.diamond,
      data: claimFor,
    })
  );
  assert.equal(await holderEarned(), walletCredit);

  const [holderBalanceBefore, reserveBeforeClaim] = await Promise.all([
    balanceOf(holderAsset),
    holderReserve(),
  ]);
  const holderConstituentIndex = configuredBasket.assets.findIndex(
    (asset) => asset.toLowerCase() === holderAsset.toLowerCase()
  );
  assert.ok(holderConstituentIndex >= 0, "Holder reward asset must be a basket constituent.");
  const holderPosition = holderConstituentIndex + 1;
  const constituentCount = configuredBasket.assets.length;
  const holderClaim = await send(
    deployment.contracts.diamond,
    buildClaimBasketHolderRewardsCall(
      fixture.basketId,
      buildBasketHolderRewardMask([holderPosition], constituentCount),
      constituentCount
    )
  );
  assert.deepEqual(
    decodeFunctionResult({
      abi: staticsBasketHolderRewardsAbi,
      functionName: "claimBasketHolderRewards",
      data: holderClaim.simulationData,
    }),
    Array.from({ length: constituentCount + 1 }, (_, position) =>
      position === holderPosition ? walletCredit : 0n
    )
  );
  const [holderPaid] = parseEventLogs({
    abi: staticsBasketHolderRewardsAbi,
    eventName: "BasketHolderRewardClaimed",
    logs: holderClaim.receipt.logs,
    strict: true,
  });
  const dust = parseEventLogs({
    abi: staticsBasketHolderRewardsAbi,
    eventName: "BasketHolderRewardDustRouted",
    logs: holderClaim.receipt.logs,
    strict: true,
  });
  assert.equal(holderPaid?.args.account.toLowerCase(), account.address.toLowerCase());
  assert.equal(holderPaid.args.asset.toLowerCase(), holderAsset.toLowerCase());
  assert.equal(holderPaid.args.amount, walletCredit);
  assert.equal((await balanceOf(holderAsset)) - holderBalanceBefore, walletCredit);
  assert.equal(
    reserveBeforeClaim - (await holderReserve()),
    walletCredit + dust.reduce((sum, event) => sum + event.args.amount, 0n)
  );
  assert.equal(await holderEarned(), 0n);
  await send(deployment.contracts.diamond, buildSetBasketHolderThirdPartyClaimsAllowedCall(true));
  const repeatClaim = await send(deployment.contracts.diamond, claimFor, 0n, recoveryWalletClient);
  assert.equal(
    decodeFunctionResult({
      abi: staticsBasketHolderRewardsAbi,
      functionName: "claimBasketHolderRewardFor",
      data: repeatClaim.simulationData,
    }),
    0n
  );

  const wethBasketId = await publicClient.readContract({
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "basketCount",
  });
  const currentCreationFee = await publicClient.readContract({
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "creationFee",
  });
  const wethLaunchMaximum = parseEther("10");
  const wethBeforeLaunch = await publicClient.readContract({
    address: deployment.contracts.weth,
    abi: wethAbi,
    functionName: "balanceOf",
    args: [account.address],
  });
  if (wethBeforeLaunch < wethLaunchMaximum) {
    await send(
      deployment.contracts.weth,
      encodeFunctionData({ abi: wethAbi, functionName: "deposit" }),
      wethLaunchMaximum - wethBeforeLaunch
    );
  }
  await send(
    deployment.contracts.weth,
    encodeFunctionData({
      abi: wethAbi,
      functionName: "approve",
      args: [deployment.contracts.diamond, wethLaunchMaximum],
    })
  );
  const wethBasketCreation = buildCreateBasketTransaction(
    {
      name: "Local Wrapped Ether Reserve",
      symbol: "lwETH",
      assets: [deployment.contracts.weth],
      bundleAmounts: [parseEther("1")],
      mintFeeTiers: [{ minActionShares: 0n, feeShares: parseEther("0.001") }],
      redemptionFeeTiers: [{ minActionShares: 0n, feeShares: parseEther("0.001") }],
      flashFeeBps: 5,
      originationFeeBps: 100,
      extensionFeeBps: 25,
      ltvBps: 7_500,
      recoveryPenaltyBps: 500,
      loanDuration: 30 * 24 * 60 * 60,
    },
    [
      {
        lpFee: 3_000,
        tickSpacing: 60,
        sqrtPriceAssetPerBasketX96: Q96,
        pairedAssetAmount: parseEther("1"),
        activateManagedPol: true,
      },
    ],
    [wethLaunchMaximum],
    (await publicClient.getBlock()).timestamp + 3_600n,
    currentCreationFee,
    await readStatics("protocolPolActivationFee")
  );
  const wethBasketCreationResult = await send(
    deployment.contracts.diamond,
    wethBasketCreation.data,
    wethBasketCreation.value
  );
  const wethBasketEvents = parseEventLogs({
    abi: staticsAbi,
    eventName: "BasketCreated",
    logs: wethBasketCreationResult.receipt.logs,
    strict: true,
  });
  const wethBasketEvent = wethBasketEvents.find((event) => event.args.basketId === wethBasketId);
  if (!wethBasketEvent) {
    throw new Error("Permissionless WETH basket creation did not emit its registry event.");
  }
  const configuredWethBasket = await publicClient.readContract({
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "basket",
    args: [wethBasketId],
  });
  if (
    configuredWethBasket.assets.length !== 1 ||
    configuredWethBasket.assets[0].toLowerCase() !== deployment.contracts.weth.toLowerCase() ||
    configuredWethBasket.token.toLowerCase() !== wethBasketEvent.args.token.toLowerCase()
  ) {
    throw new Error("Confirmed permissionless WETH basket state does not match its review.");
  }

  const stakingToken = await publicClient.readContract({
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "stakingToken",
  });
  if (stakingToken.toLowerCase() !== deployment.contracts.weth.toLowerCase()) {
    throw new Error("Local reward fixture did not expose verified WETH as its staking token.");
  }
  const stakeAmount = parseEther("1");
  const wethBeforeStake = await publicClient.readContract({
    address: deployment.contracts.weth,
    abi: wethAbi,
    functionName: "balanceOf",
    args: [account.address],
  });
  if (wethBeforeStake < stakeAmount) {
    await send(
      deployment.contracts.weth,
      encodeFunctionData({ abi: wethAbi, functionName: "deposit" }),
      stakeAmount - wethBeforeStake
    );
  }
  await send(
    deployment.contracts.weth,
    encodeFunctionData({
      abi: wethAbi,
      functionName: "approve",
      args: [deployment.contracts.diamond, stakeAmount],
    })
  );
  const stakeAllowance = await publicClient.readContract({
    address: deployment.contracts.weth,
    abi: wethAbi,
    functionName: "allowance",
    args: [account.address, deployment.contracts.diamond],
  });
  if (stakeAllowance !== stakeAmount) {
    throw new Error("Global staking did not establish the exact WETH allowance.");
  }
  const createStakeResult = await send(
    deployment.contracts.diamond,
    buildCreateAndStakeCall(stakeAmount, account.address, [
      deployment.contracts.dollar,
      deployment.contracts.weth,
    ]),
    positionCreationFee
  );
  if (!createStakeResult.simulationData) {
    throw new Error("Create-and-stake simulation returned no PositionNFT ID.");
  }
  const stakingPositionId = decodeFunctionResult({
    abi: staticsAbi,
    functionName: "createAndStake",
    data: createStakeResult.simulationData,
  });
  const initialSelections = await publicClient.readContract({
    account: account.address,
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "positionRewardAssets",
    args: [stakingPositionId],
  });
  if (
    initialSelections.length !== 2 ||
    initialSelections[0].toLowerCase() !== deployment.contracts.dollar.toLowerCase() ||
    initialSelections[1].toLowerCase() !== deployment.contracts.weth.toLowerCase()
  ) {
    throw new Error("Atomic create-and-stake did not persist both selected reward assets.");
  }
  const [portfolio, [globalAssets]] = await Promise.all([
    publicClient.readContract({
      address: deployment.contracts.diamond,
      abi: staticsPositionPortfolioAbi,
      functionName: "positionPortfolioCounts",
      args: [stakingPositionId],
    }),
    publicClient.readContract({
      address: deployment.contracts.diamond,
      abi: staticsPositionPortfolioAbi,
      functionName: "globalRewardAssetsOfPosition",
      args: [stakingPositionId, 0n, 2n],
    }),
  ]);
  assert.deepEqual(portfolio, {
    globalRewardAssetCount: 2n,
    riskSeriesCount: 0n,
    morphoMarketCount: 0n,
  });
  assert.deepEqual(
    globalAssets.map((asset) => asset.toLowerCase()),
    initialSelections.map((asset) => asset.toLowerCase())
  );
  const activationSelections = await Promise.all(
    initialSelections.map((asset) =>
      publicClient.readContract({
        account: account.address,
        address: deployment.contracts.diamond,
        abi: staticsPositionMarketAbi,
        functionName: "rewardSelection",
        args: [stakingPositionId, asset],
      })
    )
  );
  const activationTimestamp = activationSelections.reduce(
    (latest, selection) => (selection.eligibleAt > latest ? selection.eligibleAt : latest),
    0
  );
  await publicClient.request({
    method: "evm_setNextBlockTimestamp",
    params: [activationTimestamp + 1],
  });
  await publicClient.request({ method: "evm_mine" });

  const generateGlobalLoanFee = async (basketId, asset) => {
    // Loan origination fees enter the global non-swap books. Basket mint fees enter the holder books.
    await mintWalletShares(basketId, asset, parseEther("0.1"));
    const borrowed = await send(
      deployment.contracts.diamond,
      buildBorrowCall(basketId, parseEther("0.05"), account.address)
    );
    const [loanId, principals] = decodeFunctionResult({
      abi: staticsWalletCreditAbi,
      functionName: "borrow",
      data: borrowed.simulationData,
    });
    await approve(asset, deployment.contracts.diamond, principals[0]);
    await send(deployment.contracts.diamond, buildRepayCall(loanId));
  };
  await generateGlobalLoanFee(fixture.basketId, deployment.contracts.dollar);
  await generateGlobalLoanFee(wethBasketId, deployment.contracts.weth);

  const selectedRewards = [deployment.contracts.dollar, deployment.contracts.weth];
  const pendingBothAssets = await publicClient.readContract({
    account: account.address,
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "pendingRewards",
    args: [stakingPositionId, selectedRewards],
  });
  if (pendingBothAssets.some((pending) => pending === 0n)) {
    throw new Error("Loan origination fees did not accrue both selected global reward assets.");
  }
  const selectedReward = [deployment.contracts.dollar];
  const pendingBeforeOptOut = await publicClient.readContract({
    account: account.address,
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "pendingRewards",
    args: [stakingPositionId, selectedReward],
  });
  if (pendingBeforeOptOut[0] === 0n) {
    throw new Error("A confirmed Dollar loan did not accrue selected global rewards.");
  }
  await send(
    deployment.contracts.diamond,
    buildOptOutRewardAssetsCall(stakingPositionId, selectedReward)
  );
  const pendingAfterOptOut = await publicClient.readContract({
    account: account.address,
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "pendingRewards",
    args: [stakingPositionId, selectedReward],
  });
  if (pendingAfterOptOut[0] !== pendingBeforeOptOut[0]) {
    throw new Error("Reward opt-out did not preserve already earned Dollar rewards.");
  }
  await generateGlobalLoanFee(fixture.basketId, deployment.contracts.dollar);
  const pendingAfterFutureFee = await publicClient.readContract({
    account: account.address,
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "pendingRewards",
    args: [stakingPositionId, selectedReward],
  });
  if (pendingAfterFutureFee[0] !== pendingAfterOptOut[0]) {
    throw new Error("An opted-out PositionNFT continued accruing future Dollar rewards.");
  }
  await send(
    deployment.contracts.diamond,
    buildOptInRewardAssetsCall(stakingPositionId, selectedReward)
  );
  const claimMinimums = await publicClient.readContract({
    account: account.address,
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "pendingRewards",
    args: [stakingPositionId, selectedRewards],
  });
  const rewardBalancesBefore = await Promise.all([
    publicClient.readContract({
      address: deployment.contracts.dollar,
      abi: staticsDollarTokenAbi,
      functionName: "balanceOf",
      args: [account.address],
    }),
    publicClient.readContract({
      address: deployment.contracts.weth,
      abi: wethAbi,
      functionName: "balanceOf",
      args: [account.address],
    }),
  ]);
  const claimResult = await send(
    deployment.contracts.diamond,
    buildClaimRewardsCall(stakingPositionId, selectedRewards, account.address, claimMinimums)
  );
  if (!claimResult.simulationData) {
    throw new Error("Multi-asset reward claim simulation returned no outputs.");
  }
  const simulatedClaim = decodeFunctionResult({
    abi: staticsAbi,
    functionName: "claimRewards",
    data: claimResult.simulationData,
  });
  const claimedEvents = parseEventLogs({
    abi: staticsAbi,
    eventName: "RewardClaimed",
    logs: claimResult.receipt.logs,
    strict: true,
  }).filter((event) => event.args.positionId === stakingPositionId);
  const [pendingAfterClaim, rewardBalancesAfter] = await Promise.all([
    publicClient.readContract({
      account: account.address,
      address: deployment.contracts.diamond,
      abi: staticsAbi,
      functionName: "pendingRewards",
      args: [stakingPositionId, selectedRewards],
    }),
    Promise.all([
      publicClient.readContract({
        address: deployment.contracts.dollar,
        abi: staticsDollarTokenAbi,
        functionName: "balanceOf",
        args: [account.address],
      }),
      publicClient.readContract({
        address: deployment.contracts.weth,
        abi: wethAbi,
        functionName: "balanceOf",
        args: [account.address],
      }),
    ]),
  ]);
  if (
    simulatedClaim.some((claimed, index) => claimed < claimMinimums[index]) ||
    claimedEvents.length !== 2 ||
    pendingAfterClaim.some((pending) => pending !== 0n) ||
    rewardBalancesAfter.some(
      (balance, index) => balance - rewardBalancesBefore[index] < claimMinimums[index]
    )
  ) {
    throw new Error("Multi-asset reward claim did not clear and transfer both reviewed assets.");
  }
  const refreshedSelection = await publicClient.readContract({
    address: deployment.contracts.diamond,
    abi: staticsPositionMarketAbi,
    functionName: "rewardSelection",
    args: [stakingPositionId, selectedReward[0]],
  });
  assert.equal(refreshedSelection.eligibleStake, 0n);
  assert.equal(refreshedSelection.pendingStake, stakeAmount);
  assert.ok(refreshedSelection.eligibleAt > Number((await publicClient.getBlock()).timestamp));
  const beforeUnstake = await balanceOf(deployment.contracts.weth);
  await send(
    deployment.contracts.diamond,
    buildUnstakeCall(stakingPositionId, stakeAmount, account.address)
  );
  const [endingStake, endingSelections, endingStakeBalance] = await Promise.all([
    publicClient.readContract({
      account: account.address,
      address: deployment.contracts.diamond,
      abi: staticsPositionMarketAbi,
      functionName: "stakePosition",
      args: [stakingPositionId],
    }),
    publicClient.readContract({
      account: account.address,
      address: deployment.contracts.diamond,
      abi: staticsAbi,
      functionName: "positionRewardAssets",
      args: [stakingPositionId],
    }),
    publicClient.readContract({
      address: deployment.contracts.weth,
      abi: wethAbi,
      functionName: "balanceOf",
      args: [account.address],
    }),
  ]);
  if (
    endingStake.stakedBalance !== 0n ||
    endingSelections.length !== 0 ||
    endingStakeBalance - beforeUnstake !== stakeAmount
  ) {
    throw new Error("Full unstake did not return WETH and clear active reward selections.");
  }
  const stakingLegCount = await publicClient.readContract({
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "activeLegCount",
    args: [stakingPositionId],
  });
  if (stakingLegCount !== 0n) {
    throw new Error("Claimed rewards and full unstake did not clear the PositionNFT active leg.");
  }
  await send(deployment.contracts.diamond, buildClosePositionCall(stakingPositionId));
  const closedStakingOwner = await publicClient
    .readContract({
      address: deployment.contracts.diamond,
      abi: staticsAbi,
      functionName: "ownerOf",
      args: [stakingPositionId],
    })
    .catch(() => null);
  if (closedStakingOwner !== null) {
    throw new Error("Claimed and unstaked PositionNFT did not close cleanly.");
  }

  const currentBlock = await publicClient.getBlock();
  for (const oracle of [deployment.contracts.oracle, deployment.pegged.oracle]) {
    await send(
      oracle,
      encodeFunctionData({
        abi: mockOracleAbi,
        functionName: "setUpdatedAt",
        args: [currentBlock.timestamp],
      })
    );
  }

  const peggedProfileId = BigInt(deployment.pegged.profileId);
  const peggedAmount = parseEther("10");
  const peggedMintPreview = await publicClient.readContract({
    address: deployment.contracts.gateway,
    abi: staticsAbi,
    functionName: "previewPeggedMint",
    args: [peggedProfileId, peggedAmount],
  });
  await send(
    deployment.pegged.collateral,
    encodeFunctionData({
      abi: basketTokenAbi,
      functionName: "approve",
      args: [deployment.contracts.gateway, maximum(peggedMintPreview.totalCollateralIn)],
    })
  );
  const dollarBeforePeggedMint = await publicClient.readContract({
    address: deployment.contracts.dollar,
    abi: staticsDollarTokenAbi,
    functionName: "balanceOf",
    args: [account.address],
  });
  await send(
    deployment.contracts.gateway,
    buildMintPeggedCall(
      peggedProfileId,
      peggedAmount,
      maximum(peggedMintPreview.totalCollateralIn),
      account.address
    )
  );
  const dollarAfterPeggedMint = await publicClient.readContract({
    address: deployment.contracts.dollar,
    abi: staticsDollarTokenAbi,
    functionName: "balanceOf",
    args: [account.address],
  });
  if (dollarAfterPeggedMint < dollarBeforePeggedMint + peggedAmount) {
    throw new Error("Local pegged mint did not increase the Statics Dollar balance.");
  }

  const peggedRedemptionAmount = parseEther("4");
  const peggedRedemptionPreview = await publicClient.readContract({
    address: deployment.contracts.gateway,
    abi: staticsAbi,
    functionName: "previewPeggedRedemption",
    args: [peggedProfileId, peggedRedemptionAmount],
  });
  await send(
    deployment.contracts.dollar,
    encodeFunctionData({
      abi: staticsDollarTokenAbi,
      functionName: "approve",
      args: [deployment.contracts.gateway, peggedRedemptionAmount],
    })
  );
  const collateralBeforeRedemption = await publicClient.readContract({
    address: deployment.pegged.collateral,
    abi: basketTokenAbi,
    functionName: "balanceOf",
    args: [account.address],
  });
  const peggedRedemption = await send(
    deployment.contracts.gateway,
    buildRedeemPeggedCall(
      peggedProfileId,
      peggedRedemptionAmount,
      minimum(peggedRedemptionPreview.collateralOut),
      account.address
    )
  );
  assertAvailableRecombination("redeemPegged", peggedRedemption.simulationData);
  const collateralAfterRedemption = await publicClient.readContract({
    address: deployment.pegged.collateral,
    abi: basketTokenAbi,
    functionName: "balanceOf",
    args: [account.address],
  });
  if (collateralAfterRedemption <= collateralBeforeRedemption) {
    throw new Error("Local pegged redemption did not increase the USDG balance.");
  }

  console.log(
    "Local protocol integration passed: Dollar and USDG, wallet basket issuance and redemption, wallet loans and rewards, global staking, canonical LP fees and gauge rewards, and borrow-to-liquidity."
  );
} finally {
  anvil.kill("SIGTERM");
}
