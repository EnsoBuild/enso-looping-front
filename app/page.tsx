"use client";

import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import {
  useAccount,
  useConnect,
  useDisconnect,
  useSendTransaction,
  useSwitchChain,
  usePublicClient,
} from "wagmi";
import { parseUnits, formatUnits } from "viem";
import { monad } from "@/lib/wagmi";
import {
  AHYPER,
  USDC,
  CHAIN_ID,
  ENSO_API,
  REFERRAL_CODE,
  TOKEN_DECIMALS,
  LLTV,
  LEVERAGE_OPTIONS,
  buildFlashloanBundle,
  buildUsdcFlashloanBundle,
} from "@/lib/constants";

type BundleResponse = {
  tx: { data: string; to: string; from: string; value: string };
  gas: string;
};

type TokenMeta = {
  address: string;
  symbol: string;
  name: string;
  logoURI: string | null;
};

const TOKEN_ADDRESSES = [AHYPER, USDC] as const;

export default function Home() {
  const { address, isConnected, chainId } = useAccount();
  const { connectors, connect } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();
  const publicClient = usePublicClient({ chainId: CHAIN_ID });

  const [mounted, setMounted] = useState(false);
  const [inputToken, setInputToken] = useState<string>(AHYPER);
  const [amount, setAmount] = useState("");
  const [leverage, setLeverage] = useState(2);
  const [status, setStatus] = useState<
    "idle" | "loading" | "success" | "error"
  >("idle");
  const [statusMsg, setStatusMsg] = useState("");
  const [txHash, setTxHash] = useState("");
  const [needsApproval, setNeedsApproval] = useState<boolean | null>(null);
  const [approvalTx, setApprovalTx] = useState<{
    to: string;
    data: string;
    value: string;
  } | null>(null);
  const [aHyperPrice, setAHyperPrice] = useState<number | null>(null);
  const [tokenMetas, setTokenMetas] = useState<Record<string, TokenMeta>>({});
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [balances, setBalances] = useState<Record<string, bigint>>({});
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => setMounted(true), []);

  const isUsdcMode = inputToken === USDC;
  const activeTokenMeta = tokenMetas[inputToken];
  const activeSymbol =
    activeTokenMeta?.symbol ?? (isUsdcMode ? "USDC" : "aHYPER");

  // Treat wallet as disconnected until after hydration to avoid server/client mismatch
  const ready = mounted && isConnected;
  const wrongChain = ready && chainId !== CHAIN_ID;

  const activeBalanceRaw = balances[inputToken] ?? 0n;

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
        // API returns lowercased addresses; match against our constants
        const match = TOKEN_ADDRESSES.find(
          (a) => a.toLowerCase() === item.token.toLowerCase(),
        );
        if (match) result[match] = BigInt(item.amount ?? "0");
      }
      setBalances(result);
    } catch {}
  }, [address]);

  useEffect(() => {
    if (ready) fetchBalances();
  }, [ready, fetchBalances]);

  // Close dropdown on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node)
      ) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // Fetch token metadata
  useEffect(() => {
    const apiKey =
      process.env.NEXT_PUBLIC_ENSO_API_KEY ||
      "1e02632d-6feb-4a75-a157-documentation";
    TOKEN_ADDRESSES.forEach((addr) => {
      fetch(
        `${ENSO_API}/api/v1/tokens?address=${addr}&chainId=${CHAIN_ID}&includeMetadata=true&includeUnderlying=true`,
        { headers: { Authorization: `Bearer ${apiKey}` } },
      )
        .then((r) => r.json())
        .then((data) => {
          const tokens = data?.data ?? (Array.isArray(data) ? data : [data]);
          const token = tokens[0];
          if (token?.symbol) {
            const logo =
              (Array.isArray(token.logosUri) && token.logosUri.length > 0
                ? token.logosUri[0]
                : null) ??
              token.logoURI ??
              null;
            setTokenMetas((prev) => ({
              ...prev,
              [addr]: {
                address: addr,
                symbol: token.symbol,
                name: token.name ?? token.symbol,
                logoURI: logo,
              },
            }));
          }
        })
        .catch(() => {});
    });
  }, []);

  // Fetch aHYPER price
  useEffect(() => {
    const apiKey =
      process.env.NEXT_PUBLIC_ENSO_API_KEY ||
      "1e02632d-6feb-4a75-a157-documentation";
    fetch(`${ENSO_API}/api/v1/prices/${CHAIN_ID}/${AHYPER}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    })
      .then((r) => r.json())
      .then((data) => {
        const price =
          typeof data === "number"
            ? data
            : (data?.price ??
              data?.[AHYPER.toLowerCase()] ??
              data?.[AHYPER] ??
              null);
        if (typeof price === "number") setAHyperPrice(price);
      })
      .catch(() => {});
  }, []);

  const { amountInRaw, flashloanAmountRaw, healthFactor } = useMemo(() => {
    if (!amount || isNaN(Number(amount)) || Number(amount) <= 0) {
      return { amountInRaw: 0n, flashloanAmountRaw: 0n, healthFactor: 0 };
    }
    const amountIn = parseUnits(amount, TOKEN_DECIMALS);
    // flashloanAmount = (leverage - 1) * amountIn
    // This assumes aHYPER ≈ USDC in value (minted from USDC via vault)
    const flashloan =
      (amountIn * BigInt(Math.round((leverage - 1) * 1000))) / 1000n;
    // Health factor = totalCollateral * LLTV / debt
    // totalCollateral ≈ amountIn + flashloan (post-swap), debt = flashloan
    const totalCollateral = Number(amountIn + flashloan);
    const hf =
      flashloan > 0n ? (totalCollateral * LLTV) / Number(flashloan) : Infinity;
    return {
      amountInRaw: amountIn,
      flashloanAmountRaw: flashloan,
      healthFactor: hf,
    };
  }, [amount, leverage]);

  const hasAmount = amount && Number(amount) > 0;
  const insufficientBalance = hasAmount && amountInRaw > activeBalanceRaw;

  // Check approval status when amount/token changes
  useEffect(() => {
    if (!address || !hasAmount || amountInRaw === 0n || !publicClient) {
      setNeedsApproval(null);
      setApprovalTx(null);
      return;
    }
    const apiKey =
      process.env.NEXT_PUBLIC_ENSO_API_KEY ||
      "1e02632d-6feb-4a75-a157-documentation";
    const tokenToApprove = isUsdcMode ? USDC : AHYPER;
    const params = new URLSearchParams({
      chainId: CHAIN_ID.toString(),
      fromAddress: address,
      routingStrategy: "ensowallet-v2",
      tokenAddress: tokenToApprove,
      amount: amountInRaw.toString(),
    });
    fetch(`${ENSO_API}/api/v1/wallet/approve?${params}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    })
      .then((r) => r.json())
      .then(async (data) => {
        if (!data?.tx?.data || !data?.spender) {
          setNeedsApproval(false);
          setApprovalTx(null);
          return;
        }
        // Double-check on-chain allowance before requiring approval
        try {
          const allowance = await publicClient.readContract({
            address: tokenToApprove as `0x${string}`,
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
            args: [address, data.spender as `0x${string}`],
          });
          if ((allowance as bigint) >= amountInRaw) {
            setNeedsApproval(false);
            setApprovalTx(null);
          } else {
            setNeedsApproval(true);
            setApprovalTx(data.tx);
          }
        } catch {
          // On-chain check failed (e.g. RPC gas limit) — fall back to showing approve
          setNeedsApproval(true);
          setApprovalTx(data.tx);
        }
      })
      .catch(() => {
        // API call failed — assume no approval needed, let execution handle it
        setNeedsApproval(false);
        setApprovalTx(null);
      });
  }, [address, amountInRaw, isUsdcMode, hasAmount, publicClient]);

  const handleApprove = async () => {
    if (!approvalTx) return;
    setStatus("loading");
    setStatusMsg("Approve token spend in wallet...");
    setTxHash("");
    try {
      const hash = await sendTransactionAsync({
        to: approvalTx.to as `0x${string}`,
        data: approvalTx.data as `0x${string}`,
        value: BigInt(approvalTx.value || "0"),
      });
      setStatusMsg("Waiting for approval confirmation...");
      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash });
      }
      setNeedsApproval(false);
      setApprovalTx(null);
      setStatus("idle");
      setStatusMsg("");
    } catch (e: any) {
      setStatus("error");
      setStatusMsg(e?.shortMessage || e?.message || "Unknown error");
    }
  };

  const handleExecute = async () => {
    if (!address) return;
    setStatus("loading");
    setStatusMsg("Building flashloan bundle...");
    setTxHash("");
    const apiKey =
      process.env.NEXT_PUBLIC_ENSO_API_KEY ||
      "1e02632d-6feb-4a75-a157-documentation";
    try {
      const bundle = isUsdcMode
        ? buildUsdcFlashloanBundle(address, amountInRaw, flashloanAmountRaw)
        : buildFlashloanBundle(address, amountInRaw, flashloanAmountRaw);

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
      setStatusMsg("Confirm leverage transaction in wallet...");

      const hash = await sendTransactionAsync({
        to: data.tx.to as `0x${string}`,
        data: data.tx.data as `0x${string}`,
        value: BigInt(data.tx.value || "0"),
        gas: data.gas ? BigInt(data.gas) : undefined,
      });

      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash });
      }

      setTxHash(hash);
      setStatus("success");
      setStatusMsg("Transaction sent!");
      fetchBalances();
    } catch (e: any) {
      setStatus("error");
      setStatusMsg(e?.shortMessage || e?.message || "Unknown error");
    }
  };

  const formattedBalance = formatUnits(activeBalanceRaw, TOKEN_DECIMALS);

  const setPercentage = (pct: number) => {
    if (activeBalanceRaw === 0n) return;
    const val = (activeBalanceRaw * BigInt(pct)) / 100n;
    setAmount(formatUnits(val, TOKEN_DECIMALS));
  };

  const usdValue =
    aHyperPrice != null && amount && Number(amount) > 0
      ? isUsdcMode
        ? Number(amount)
        : Number(amount) * aHyperPrice
      : null;

  const canExecute =
    ready &&
    !wrongChain &&
    hasAmount &&
    status !== "loading" &&
    healthFactor > 1 &&
    !insufficientBalance &&
    needsApproval === false;

  const canApprove =
    ready &&
    !wrongChain &&
    hasAmount &&
    status !== "loading" &&
    !insufficientBalance &&
    needsApproval === true;

  const approvalLoading = hasAmount && needsApproval === null && status !== "loading";

  const buttonLabel = !ready
    ? "Connect Wallet"
    : wrongChain
      ? "Switch Network"
      : status === "loading"
        ? needsApproval
          ? "Approving..."
          : "Executing Leverage..."
        : approvalLoading
          ? "Checking approval..."
          : needsApproval
            ? `Approve ${activeSymbol}`
            : "Execute Leverage";

  return (
    <main className="min-h-screen flex items-start justify-center pt-20 px-4">
      <div className="bg-card rounded-2xl p-6 w-full max-w-[420px] flex flex-col gap-5">
        {/* Header */}
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold">aHYPER Leverage</h1>
          {ready ? (
            <button
              onClick={() => disconnect()}
              className="text-sm px-3 py-1.5 rounded-lg bg-border text-zinc-300 hover:bg-zinc-700 transition-colors"
            >
              {address?.slice(0, 6)}...{address?.slice(-4)}
            </button>
          ) : (
            <button
              onClick={() => connect({ connector: connectors[0] })}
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
            Switch to Monad
          </button>
        )}

        {/* Amount Input */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-zinc-500 text-xs">
              Available:{" "}
              <span className="text-zinc-300 font-medium">
                {Number(formattedBalance).toFixed(2)} {activeSymbol}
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
                {activeTokenMeta?.logoURI && (
                  <img
                    src={activeTokenMeta.logoURI}
                    alt={activeSymbol}
                    className="w-5 h-5 rounded-full shrink-0"
                  />
                )}
                <span className="text-sm font-medium">{activeSymbol}</span>
                <svg
                  className={`w-3.5 h-3.5 text-zinc-400 transition-transform shrink-0 ${dropdownOpen ? "rotate-180" : ""}`}
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M19 9l-7 7-7-7"
                  />
                </svg>
              </button>
              {dropdownOpen && (
                <div className="absolute right-0 top-full mt-1 w-44 bg-card border border-border rounded-xl shadow-lg z-10 overflow-hidden">
                  {TOKEN_ADDRESSES.map((addr) => {
                    const meta = tokenMetas[addr];
                    const symbol =
                      meta?.symbol ?? (addr === USDC ? "USDC" : "aHYPER");
                    const isActive = inputToken === addr;
                    return (
                      <button
                        key={addr}
                        type="button"
                        onClick={() => {
                          setInputToken(addr);
                          setAmount("");
                          setDropdownOpen(false);
                        }}
                        className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm transition-colors ${
                          isActive
                            ? "bg-accent/10 text-accent"
                            : "text-zinc-300 hover:bg-border"
                        }`}
                      >
                        {meta?.logoURI ? (
                          <img
                            src={meta.logoURI}
                            alt={symbol}
                            className="w-5 h-5 rounded-full"
                          />
                        ) : (
                          <div className="w-5 h-5 rounded-full bg-zinc-700" />
                        )}
                        <div className="text-left">
                          <div className="font-medium">{symbol}</div>
                          {meta?.name && meta.name !== symbol && (
                            <div className="text-[10px] text-zinc-500">
                              {meta.name}
                            </div>
                          )}
                        </div>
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
        {amount && Number(amount) > 0 && (
          <div className="border-t border-border pt-3 space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-zinc-500">Your deposit</span>
              <span>
                {amount} {activeSymbol}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-500">Flashloan</span>
              <span>
                {formatUnits(flashloanAmountRaw, TOKEN_DECIMALS)} USDC
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-500">Total position</span>
              <span>~{(Number(amount) * leverage).toFixed(2)} aHYPER</span>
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
                href={`${monad.blockExplorers.default.url}/tx/${txHash}`}
                target="_blank"
                rel="noopener noreferrer"
                className="block mt-1 underline text-xs"
              >
                View on explorer
              </a>
            )}
          </div>
        )}

        {/* Execute Button */}
        <button
          type="button"
          disabled={needsApproval ? !canApprove : !canExecute}
          onClick={needsApproval ? handleApprove : handleExecute}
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
