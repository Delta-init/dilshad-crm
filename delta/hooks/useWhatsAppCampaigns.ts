"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import api from "@/lib/axios";

/*
 * WhatsApp campaigns (2026-11-29): one person's linked WhatsApp sends one offer to one team's open leads — two, a wait
 * of about two minutes, the next two. A Super Admin only. The API is /whatsapp/campaigns
 * (backend/src/routes/whatsappCampaignRoutes.ts).
 */

export type CampaignCurrency = "AED" | "INR";
export interface CampaignFile { file: string; name: string; mime: string; size: number }
export interface CampaignMessage { text: string; file: CampaignFile | null }
export type CampaignStatus = "draft" | "running" | "paused" | "done";
export interface Campaign {
  id: string; name: string; status: CampaignStatus; onlyChatted: boolean; dailyLimit: number;
  messages: Record<CampaignCurrency, CampaignMessage>;
  sender: { id: string; name: string; linked: boolean };
  team: { id: string; name: string };
  startedAt: string | null; nextBatchAt: string | null; createdByName: string; createdAt: string;
  /** Sending, yet nothing going: why (outside working hours, the sender not linked, the day's limit). */
  waitingFor?: string;
  progress: { waiting: number; sent: number; failed: number; skipped: number; sentToday: number };
}
export interface CampaignInput {
  name: string; sender: string; team: string; onlyChatted: boolean; dailyLimit: number;
  messages: Record<CampaignCurrency, CampaignMessage>;
}
export interface CampaignOptions {
  senders: { id: string; name: string; phone: string; linked: boolean }[];
  teams: { id: string; name: string }[];
}
export interface CampaignPreview {
  total: number; byCurrency: Record<CampaignCurrency, number>;
  left: { notOpen: number; noNumber: number; otherCountry: number; noMessageForCurrency: number; optedOut: number; neverChatted: number; sameNumber: number };
  sample: { name: string; chat: string; currency: CampaignCurrency }[];
}
export interface CampaignSend { id: string; lead: string; name: string; chat: string; currency: CampaignCurrency; status: "waiting" | "sending" | "sent" | "failed" | "skipped"; reason: string; sentAt: string | null; firstMessageAt?: string | null }
/** What narrows a campaign's list: a search, a country code, and the days (Dubai) the person first wrote between. */
export interface CampaignSendFilters { status: string; q: string; code: string; from: string; to: string; page: number; limit: number }

const data = <T,>(r: { data: { data: T } }) => r.data.data;
const KEY = ["whatsapp-campaigns"];

function useRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: KEY });
}

/** The campaigns; looked at again every 20 seconds while one is running. */
export function useCampaigns(enabled = true) {
  return useQuery({
    queryKey: [...KEY, "list"],
    queryFn: async () => data<Campaign[]>(await api.get("/whatsapp/campaigns")),
    enabled,
    retry: false,
    refetchInterval: (q) => (q.state.data?.some((c) => c.status === "running") ? 20_000 : false),
  });
}

export function useCampaignOptions(enabled = true) {
  return useQuery({ queryKey: [...KEY, "options"], queryFn: async () => data<CampaignOptions>(await api.get("/whatsapp/campaigns/options")), enabled, retry: false });
}

export function useCampaignPreview(id: string | null) {
  return useQuery({ queryKey: [...KEY, "preview", id], queryFn: async () => data<CampaignPreview>(await api.get(`/whatsapp/campaigns/${id}/preview`)), enabled: !!id, retry: false });
}

export function useCampaignSends(id: string | null, f: CampaignSendFilters) {
  return useQuery({
    queryKey: [...KEY, "sends", id, f],
    queryFn: async () => data<{ total: number; page: number; limit: number; rows: CampaignSend[] }>(await api.get(`/whatsapp/campaigns/${id}/sends`, { params: f })),
    enabled: !!id,
    retry: false,
    refetchInterval: 30_000,
    placeholderData: (prev) => prev,
  });
}

export function useSaveCampaign() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async ({ id, input }: { id?: string; input: CampaignInput }) =>
      data<Campaign>(id ? await api.put(`/whatsapp/campaigns/${id}`, input) : await api.post("/whatsapp/campaigns", input)),
    onSuccess: refresh,
  });
}

export function useCampaignAction() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async ({ id, action }: { id: string; action: "start" | "pause" }) => data<Campaign>(await api.post(`/whatsapp/campaigns/${id}/${action}`)),
    onSuccess: refresh,
  });
}

export function useCampaignTest() {
  return useMutation({
    mutationFn: async ({ id, phone }: { id: string; phone: string }) => data<{ chat: string; currency: CampaignCurrency }>(await api.post(`/whatsapp/campaigns/${id}/test`, { phone })),
  });
}

/** One person on the list, now, by hand. */
export function useCampaignSendNow() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async ({ id, sendId }: { id: string; sendId: string }) => data<{ chat: string; name: string; currency: CampaignCurrency }>(await api.post(`/whatsapp/campaigns/${id}/sends/${sendId}/send`)),
    onSettled: refresh,
  });
}
