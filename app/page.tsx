"use client";

import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import {
  useAccount,
  useConnect,
  useDisconnect,
  useSendCalls,
  useCallsStatus,
  useSwitchChain,
  usePublicClient,
} from "wagmi";
import { parseEther, formatEther, parseUnits, formatUnits } from "viem";
import { mainnet } from "@/lib/wagmi";
import {
  ETH,
  WETH,
  USDC,
  CHAIN_ID,
  ENSO_API,
  REFERRAL_CODE,
  WETH_DECIMALS,
  USDC_DECIMALS,
  LLTV,
  LEVERAGE_OPTIONS,
  buildFlashloanBundle,
  buildWethFlashloanBundle,
} from "@/lib/constants";

const INPUT_TOKENS = [
  { address: ETH, symbol: "ETH", decimals: 18 },
  { address: WETH, symbol: "WETH", decimals: 18 },
] as const;

type ApprovalTx = { to: string; from: string; data: string };

type BundleResponse = {
  tx: { data: string; to: string; from: string; value: string };
  gas: string;
  approvals?: ApprovalTx[];
};

export default function Home() {
  const { address, isConnected, chainId } = useAccount();
  const { connectors, connect } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();
  const { sendCallsAsync } = useSendCalls();
  const publicClient = usePublicClient({ chainId: CHAIN_ID });
  const [callsBatchId, setCallsBatchId] = useState<string | undefined>();
  const callsStatus = useCallsStatus({
    id: callsBatchId as string,
    query: { enabled: !!callsBatchId, refetchInterval: 2000 },
  });

  const [mounted, setMounted] = useState(false);
  const [inputToken, setInputToken] = useState<string>(ETH);
  const [amount, setAmount] = useState("");
  const [leverage, setLeverage] = useState(2);
  const [status, setStatus] = useState<
    "idle" | "loading" | "success" | "error"
  >("idle");
  const [statusMsg, setStatusMsg] = useState("");
  const [txHash, setTxHash] = useState("");
  const [ethPrice, setEthPrice] = useState<number | null>(null);
  const [balances, setBalances] = useState<Record<string, bigint>>({});
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => setMounted(true), []);

  // Extract tx hash from batch status
  useEffect(() => {
    const receipts = callsStatus.data?.receipts;
    if (receipts?.length) {
      const lastReceipt = receipts[receipts.length - 1];
      if (lastReceipt?.transactionHash) {
        setTxHash(lastReceipt.transactionHash);
      }
    }
  }, [callsStatus.data]);

  const ready = mounted && isConnected;
  const wrongChain = ready && chainId !== CHAIN_ID;
  const isWethMode = inputToken === WETH;
  const activeSymbol = isWethMode ? "WETH" : "ETH";
  const activeBalanceRaw = balances[inputToken] ?? 0n;

  // Close dropdown on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // Fetch balances from Enso API
  const fetchBalances = useCallback(async () => {
    if (!address) return;
    const apiKey =
      process.env.NEXT_PUBLIC_ENSO_API_KEY ||
      "1e02632d-6feb-4a75-a157-documentation";
    try {
      const res = await fetch(
        `${ENSO_API}/api/v1/wallet/balances?chainId=${CHAIN_ID}&eoaAddress=${address}&useEoa=true`,
        { headers: { Authorization: `Bearer ${apiKey}` } },
      );
      if (!res.ok) return;
      const data = await res.json();
      const result: Record<string, bigint> = {};
      for (const item of data) {
        if (!item.token) continue;
        const match = INPUT_TOKENS.find(
          (t) => t.address.toLowerCase() === item.token.toLowerCase(),
        );
        if (match) result[match.address] = BigInt(item.amount ?? "0");
      }
      setBalances(result);
    } catch {}
  }, [address]);

  useEffect(() => {
    if (ready) fetchBalances();
  }, [ready, fetchBalances]);

  // Fetch ETH price
  useEffect(() => {
    const apiKey =
      process.env.NEXT_PUBLIC_ENSO_API_KEY ||
      "1e02632d-6feb-4a75-a157-documentation";
    fetch(`${ENSO_API}/api/v1/prices/${CHAIN_ID}/${WETH}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    })
      .then((r) => r.json())
      .then((data) => {
        const price =
          typeof data === "number"
            ? data
            : (data?.price ??
              data?.[WETH.toLowerCase()] ??
              data?.[WETH] ??
              null);
        if (typeof price === "number") setEthPrice(price);
      })
      .catch(() => {});
  }, []);

  // Compute flashloan amount in USDC based on ETH price
  const { amountInRaw, flashloanAmountRaw, healthFactor } = useMemo(() => {
    if (
      !amount ||
      isNaN(Number(amount)) ||
      Number(amount) <= 0 ||
      ethPrice == null
    ) {
      return { amountInRaw: 0n, flashloanAmountRaw: 0n, healthFactor: 0 };
    }
    const amountIn = parseEther(amount);
    // flashloanAmount in USDC = (leverage - 1) * amountIn_ETH * ethPrice
    const ethValueUsd = Number(amount) * ethPrice;
    const flashloanUsd = ethValueUsd * (leverage - 1);
    const flashloan = parseUnits(flashloanUsd.toFixed(USDC_DECIMALS), USDC_DECIMALS);
    // Health factor: collateral_value / debt = (leverage * ethValueUsd * LLTV) / flashloanUsd
    const hf =
      flashloanUsd > 0
        ? (leverage * ethValueUsd * LLTV) / flashloanUsd
        : Infinity;
    return {
      amountInRaw: amountIn,
      flashloanAmountRaw: flashloan,
      healthFactor: hf,
    };
  }, [amount, leverage, ethPrice]);

  const hasAmount = amount && Number(amount) > 0;
  const insufficientBalance = hasAmount && amountInRaw > activeBalanceRaw;

  const handleExecute = async () => {
    if (!address) return;
    setStatus("loading");
    setStatusMsg("Building flashloan bundle...");
    setTxHash("");
    const apiKey =
      process.env.NEXT_PUBLIC_ENSO_API_KEY ||
      "1e02632d-6feb-4a75-a157-documentation";
    try {
      const bundle = isWethMode
        ? buildWethFlashloanBundle(address, amountInRaw, flashloanAmountRaw)
        : buildFlashloanBundle(address,
        amountInRaw,
        flashloanAmountRaw,
      );

      const params = new URLSearchParams({
        chainId: CHAIN_ID.toString(),
        fromAddress: address,
        receiver: address,
        referralCode: REFERRAL_CODE,
        routingStrategy: "ensowallet-v2",
      });

      const res = await fetch(`${ENSO_API}/api/v1/shortcuts/bundle?${params}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(bundle),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.description || err.message || "API error");
      }

      const data: BundleResponse = await res.json();

      // Collect all calls: setAuthorization(s) + token approval (WETH only) + main tx
      setStatusMsg("Checking approvals...");
      const calls: {
        to: `0x${string}`;
        data: `0x${string}`;
        value: bigint;
      }[] = [];

      // setAuthorization calls from bundle response
      if (data.approvals?.length && publicClient) {
        for (const approval of data.approvals) {
          const authorizedAddr = ("0x" +
            approval.data.slice(34, 74)) as `0x${string}`;
          let alreadyAuthorized = false;
          try {
            alreadyAuthorized = (await publicClient.readContract({
              address: approval.to as `0x${string}`,
              abi: [
                {
                  name: "isAuthorized",
                  type: "function",
                  stateMutability: "view",
                  inputs: [
                    { name: "authorizer", type: "address" },
                    { name: "authorized", type: "address" },
                  ],
                  outputs: [{ type: "bool" }],
                },
              ],
              functionName: "isAuthorized",
              args: [address, authorizedAddr],
            })) as boolean;
          } catch {}
          if (!alreadyAuthorized) {
            calls.push({
              to: approval.to as `0x${string}`,
              data: approval.data as `0x${string}`,
              value: 0n,
            });
          }
        }
      }

      // WETH approval (only needed in WETH mode)
      if (isWethMode) {
        try {
          const approveParams = new URLSearchParams({
            chainId: CHAIN_ID.toString(),
            fromAddress: address,
            routingStrategy: "ensowallet-v2",
            tokenAddress: WETH,
            amount: amountInRaw.toString(),
          });
          const approveRes = await fetch(
            `${ENSO_API}/api/v1/wallet/approve?${approveParams}`,
            { headers: { Authorization: `Bearer ${apiKey}` } },
          );
          const approveData = await approveRes.json();
          if (approveData?.tx?.data && approveData?.spender && publicClient) {
            try {
              const allowance = await publicClient.readContract({
                address: WETH as `0x${string}`,
                abi: [
                  {
                    name: "allowance",
                    type: "function",
                    stateMutability: "view",
                    inputs: [
                      { name: "owner", type: "address" },
                      { name: "spender", type: "address" },
                    ],
                    outputs: [{ type: "uint256" }],
                  },
                ],
                functionName: "allowance",
                args: [address, approveData.spender as `0x${string}`],
              });
              if ((allowance as bigint) < amountInRaw) {
                calls.push({
                  to: approveData.tx.to as `0x${string}`,
                  data: approveData.tx.data as `0x${string}`,
                  value: 0n,
                });
              }
            } catch {
              calls.push({
                to: approveData.tx.to as `0x${string}`,
                data: approveData.tx.data as `0x${string}`,
                value: 0n,
              });
            }
          }
        } catch {}
      }

      // Main leverage tx (value includes ETH to wrap in ETH mode)
      calls.push({
        to: data.tx.to as `0x${string}`,
        data: data.tx.data as `0x${string}`,
        value: BigInt(data.tx.value || "0"),
      });

      const totalTxs = calls.length;
      setStatusMsg(
        totalTxs > 1
          ? `Confirm ${totalTxs} transactions in wallet...`
          : "Confirm transaction in wallet...",
      );

      const result = await sendCallsAsync({
        calls,
        chainId: CHAIN_ID,
        experimental_fallback: true,
      });

      setCallsBatchId(result.id);
      setStatus("success");
      setStatusMsg(
        totalTxs > 1
          ? `${totalTxs} transactions sent!`
          : "Transaction sent!",
      );
      fetchBalances();
    } catch (e: any) {
      setStatus("error");
      setStatusMsg(e?.shortMessage || e?.message || "Unknown error");
    }
  };

  const formattedBalance = formatEther(activeBalanceRaw);

  const setPercentage = (pct: number) => {
    if (activeBalanceRaw === 0n) return;
    const val = (activeBalanceRaw * BigInt(pct)) / 100n;
    setAmount(formatEther(val));
  };

  const usdValue =
    ethPrice != null && amount && Number(amount) > 0
      ? Number(amount) * ethPrice
      : null;

  const canExecute =
    ready &&
    !wrongChain &&
    hasAmount &&
    status !== "loading" &&
    healthFactor > 1 &&
    !insufficientBalance &&
    ethPrice != null;

  const buttonLabel = !ready
    ? "Connect Wallet"
    : wrongChain
      ? "Switch Network"
      : status === "loading"
        ? "Executing..."
        : "Execute Leverage";

  return (
    <main className="min-h-screen flex items-start justify-center pt-20 px-4">
      <div className="bg-card rounded-2xl p-6 w-full max-w-[420px] flex flex-col gap-5">
        {/* Header */}
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold">ETH Leverage</h1>
          {ready ? (
            <button
              onClick={() => disconnect()}
              className="text-sm px-3 py-1.5 rounded-lg bg-border text-zinc-300 hover:bg-zinc-700 transition-colors"
            >
              {address?.slice(0, 6)}...{address?.slice(-4)}
            </button>
          ) : (
            <button
              onClick={() => {
                const injectedConnector =
                  connectors.find((c) => c.type === "injected") ??
                  connectors[0];
                if (injectedConnector)
                  connect({ connector: injectedConnector });
              }}
              className="text-sm px-3 py-1.5 rounded-lg bg-accent text-black font-medium hover:bg-accent/90 transition-colors"
            >
              Connect
            </button>
          )}
        </div>

        {wrongChain && (
          <button
            onClick={() => switchChain({ chainId: CHAIN_ID })}
            className="w-full py-2 rounded-lg bg-yellow-600/20 text-yellow-400 text-sm font-medium hover:bg-yellow-600/30 transition-colors"
          >
            Switch to Ethereum
          </button>
        )}

        {/* Amount Input */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-zinc-500 text-xs">
              Available:{" "}
              <span className="text-zinc-300 font-medium">
                {Number(formattedBalance).toFixed(4)} {activeSymbol}
              </span>
            </span>
            <div className="flex gap-1 items-center">
              {[25, 50, 75, 100].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => setPercentage(pct)}
                  className="px-1.5 py-0.5 rounded text-[10px] text-accent hover:bg-accent/10 transition-colors"
                >
                  {pct}
                </button>
              ))}
              <span className="text-[10px] text-zinc-500">%</span>
            </div>
          </div>
          <div className="flex items-center bg-bg rounded-xl border border-border focus-within:border-accent transition-colors">
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              pattern="[0-9.,]*"
              value={amount}
              onChange={(e) =>
                setAmount(e.target.value.replace(/[^0-9.]/g, ""))
              }
              className="flex-1 min-w-0 bg-transparent px-4 py-4 text-xl font-medium placeholder:text-zinc-600"
            />
            {/* Token Dropdown */}
            <div className="relative shrink-0 mr-2" ref={dropdownRef}>
              <button
                type="button"
                onClick={() => setDropdownOpen((o) => !o)}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-border hover:bg-zinc-700 transition-colors whitespace-nowrap"
              >
                <span className="text-sm font-medium">{activeSymbol}</span>
                <svg
                  className={`w-3.5 h-3.5 text-zinc-400 transition-transform shrink-0 ${dropdownOpen ? "rotate-180" : ""}`}
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </button>
              {dropdownOpen && (
                <div className="absolute right-0 top-full mt-1 w-36 bg-card border border-border rounded-xl shadow-lg z-10 overflow-hidden">
                  {INPUT_TOKENS.map((token) => {
                    const isActive = inputToken === token.address;
                    return (
                      <button
                        key={token.address}
                        type="button"
                        onClick={() => {
                          setInputToken(token.address);
                          setAmount("");
                          setDropdownOpen(false);
                        }}
                        className={`w-full px-3 py-2.5 text-sm text-left transition-colors ${
                          isActive
                            ? "bg-accent/10 text-accent"
                            : "text-zinc-300 hover:bg-border"
                        }`}
                      >
                        <span className="font-medium">{token.symbol}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
          {usdValue != null && (
            <div className="text-xs text-zinc-500 mt-1.5 px-1">
              ≈ ${usdValue.toFixed(2)} USD
            </div>
          )}
        </div>

        {/* Leverage Selector */}
        <div>
          <span className="text-zinc-500 text-xs mb-1.5 block">Leverage</span>
          <div className="flex gap-2">
            {LEVERAGE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setLeverage(opt.value)}
                className={`flex-1 py-2 rounded-lg text-sm font-medium transition-colors ${
                  leverage === opt.value
                    ? "bg-accent text-black"
                    : "bg-bg border border-border text-zinc-400 hover:border-zinc-500"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Summary */}
        {hasAmount && ethPrice != null && (
          <div className="border-t border-border pt-3 space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-zinc-500">Your deposit</span>
              <span>{amount} {activeSymbol}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-500">Flashloan</span>
              <span>
                {formatUnits(flashloanAmountRaw, USDC_DECIMALS)} USDC
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-500">Total position</span>
              <span>~{(Number(amount) * leverage).toFixed(4)} WETH</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-500">Health factor</span>
              <span
                className={
                  healthFactor > 1.5
                    ? "text-accent"
                    : healthFactor > 1.1
                      ? "text-yellow-400"
                      : "text-red-400"
                }
              >
                {healthFactor === Infinity ? "∞" : healthFactor.toFixed(2)}
              </span>
            </div>
            {insufficientBalance && (
              <div className="text-red-400 text-xs pt-1">
                Insufficient {activeSymbol} balance
              </div>
            )}
          </div>
        )}

        {/* Status */}
        {status !== "idle" && (
          <div
            className={`rounded-lg px-3 py-2 text-sm ${
              status === "loading"
                ? "bg-blue-500/10 text-blue-400"
                : status === "success"
                  ? "bg-accent/10 text-accent"
                  : "bg-red-500/10 text-red-400"
            }`}
          >
            {statusMsg}
            {txHash && (
              <a
                href={`${mainnet.blockExplorers.default.url}/tx/${txHash}`}
                target="_blank"
                rel="noopener noreferrer"
                className="block mt-1 underline text-xs"
              >
                View on Etherscan
              </a>
            )}
          </div>
        )}

        {/* Execute Button */}
        <button
          type="button"
          disabled={!canExecute}
          onClick={handleExecute}
          className="w-full py-5 rounded-xl bg-accent text-black text-lg font-semibold hover:bg-accent/90 disabled:bg-zinc-800 disabled:text-zinc-600 disabled:cursor-not-allowed transition-colors"
        >
          {buttonLabel}
        </button>

        <p className="text-[10px] text-zinc-600 text-center">
          Powered by Enso Finance
        </p>
      </div>
    </main>
  );
}
