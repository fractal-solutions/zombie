import { mkdirSync } from "node:fs";
import path from "node:path";
import { AsyncNode } from "@fractal-solutions/qflow";
import {
  DurableFlow,
  SQLiteCheckpointer,
  WaitForApprovalNode,
} from "@fractal-solutions/qflow/durable";
import { ReplaySafeNode } from "@fractal-solutions/qflow/side-effects";
import {
  findCustomerByName,
  getOverallPricing,
  getPayment,
  getPricingPlan,
  getRider,
  getRide,
  insertPayment,
  insertRide,
  insertRideEvent,
  listRides,
  listZones,
  setRiderKyc,
  setRiderLocation,
  setRidePayoutStatus,
  type Ride,
  type Rider,
} from "../lib/db";
import {
  computeRideMetrics,
  type LngLat,
  type RideMetrics,
} from "../lib/geo";

const runsPath = process.env.QFLOW_DB ?? path.join(process.cwd(), "data", "qflow-runs.db");
mkdirSync(path.dirname(runsPath), { recursive: true });

export const checkpointer = new SQLiteCheckpointer(runsPath, {
  workerId: `dispatch-${process.pid}`,
  leaseMs: 60_000,
});

// qflow's published types are narrower than its runtime (UUID-only run ids and
// void-returning async hooks). These aliases keep the durable runtime behaviour
// while letting TypeScript model the actual hook contract we use.
type AnyConstructor = new (...args: any[]) => any;
const AsyncNodeAny = AsyncNode as unknown as AnyConstructor;
const DurableFlowAny = DurableFlow as unknown as AnyConstructor;
const WaitForApprovalNodeAny = WaitForApprovalNode as unknown as AnyConstructor;
const ReplaySafeNodeAny = ReplaySafeNode as unknown as AnyConstructor;
const cp = checkpointer as any;

class LoadRiderNode extends AsyncNodeAny {
  async prepAsync(shared: Record<string, any>) {
    return shared.riderId as string;
  }

  async execAsync(riderId: string) {
    const rider = getRider(riderId);
    if (!rider) throw new Error(`Rider '${riderId}' not found`);
    return rider;
  }

  async postAsync(shared: Record<string, any>, _prep: string, rider: Rider) {
    shared.rider = rider;
    return "default";
  }
}

class VerifyRiderNode extends AsyncNodeAny {
  async execAsync(_prep: unknown, shared: Record<string, any>) {
    setRiderKyc(shared.riderId, "verified");
    return { verified: true };
  }

  async postAsync(shared: Record<string, any>, _prep: unknown, result: unknown) {
    shared.kycResult = result;
    return "default";
  }
}

class RejectRiderNode extends AsyncNodeAny {
  async execAsync(_prep: unknown, shared: Record<string, any>) {
    setRiderKyc(shared.riderId, "rejected");
    return { verified: false };
  }

  async postAsync(shared: Record<string, any>, _prep: unknown, result: unknown) {
    shared.kycResult = result;
    return "default";
  }
}

export function buildOnboardingFlow() {
  const load = new LoadRiderNode();
  const gate = new WaitForApprovalNodeAny({
    approvalId: "{{riderId}}",
    promptKey: "approvalPrompt",
    resultKey: "approval",
  });
  const approve = new VerifyRiderNode();
  const reject = new RejectRiderNode();

  load.next(gate);
  gate.next(approve, "approve");
  gate.next(reject, "reject");

  return new DurableFlowAny(load, {
    checkpointer,
    name: "rider-kyc",
    version: "1.0.0",
    onVersionMismatch: "migrate",
    migrate: ({ shared }: any) => shared,
  });
}

export async function startOnboarding(riderId: string) {
  const rider = getRider(riderId);
  if (!rider) throw new Error(`Rider '${riderId}' not found`);
  const runId = `kyc:${riderId}`;
  return buildOnboardingFlow().runDurable({
    runId,
    shared: {
      riderId,
      approvalPrompt: `Review KYC for ${rider.name} (${rider.phone})`,
    },
  });
}

type TripInput = {
  rideId: string;
  riderId: string;
  client: string;
  reason: string;
  origin: LngLat;
  destination: LngLat;
  originLabel?: string;
  destinationLabel?: string;
  durationMin?: number;
  planId?: string | null;
};

class LoadTripInputNode extends AsyncNodeAny {
  async prepAsync(shared: Record<string, any>) {
    return shared.tripInput as TripInput;
  }

  async execAsync(input: TripInput) {
    const rider = getRider(input.riderId);
    if (!rider) throw new Error(`Rider '${input.riderId}' not found`);
    if (rider.kyc_status !== "verified") {
      throw new Error(`Rider '${rider.name}' has not completed KYC`);
    }
    return { rider, input };
  }

  async postAsync(shared: Record<string, any>, _prep: TripInput, result: { rider: Rider; input: TripInput }) {
    shared.rider = result.rider;
    shared.tripInput = result.input;
    return "default";
  }
}

class ComputeTripMetricsNode extends AsyncNodeAny {
  async prepAsync(shared: Record<string, any>) {
    return shared.tripInput as TripInput;
  }

  async execAsync(input: TripInput) {
    const customer = findCustomerByName(input.client);
    const planId = input.planId || customer?.plan_id || null;
    const plan = planId ? getPricingPlan(planId) : null;
    const metrics = computeRideMetrics({
      origin: input.origin,
      destination: input.destination,
      zones: listZones(),
      durationMin: input.durationMin,
      plan,
      defaultPlan: getOverallPricing(),
    });
    return { metrics, plan, customer };
  }

  async postAsync(
    shared: Record<string, any>,
    input: TripInput,
    result: { metrics: RideMetrics; plan: { id?: string; name?: string; kind: string } | null; customer: { name: string } | null },
  ) {
    const { metrics, plan, customer } = result;
    shared.trip = {
      id: input.rideId,
      rider_id: input.riderId,
      client: input.client || "Walk-in customer",
      reason: input.reason || "General delivery",
      origin_lat: input.origin[1],
      origin_lng: input.origin[0],
      destination_lat: input.destination[1],
      destination_lng: input.destination[0],
      origin_label: input.originLabel ?? null,
      destination_label: input.destinationLabel ?? null,
      distance_km: metrics.distanceKm,
      duration_min: metrics.durationMin,
      origin_zone_id: metrics.originZoneId,
      destination_zone_id: metrics.destinationZoneId,
      estimated_fare: metrics.estimatedFare,
      pricing_plan_id: plan?.id ?? null,
      pricing_plan_name: plan?.name ?? (customer ? "Overall pricing" : null),
      pricing_kind: plan?.kind ?? "full",
      status: "logged",
      payout_status: "unpaid",
      metrics,
    };
    return "default";
  }
}

export function buildTripFlow() {
  const load = new LoadTripInputNode();
  const compute = new ComputeTripMetricsNode();
  const persist = new ReplaySafeNodeAny({
    kind: "ride",
    operationId: "{{rideId}}",
    inputKey: "trip",
    resultKey: "ride",
    execute: ({ input }: { input: any }) => {
      const ride = insertRide(input);
      insertRideEvent({
        ride_id: ride.id,
        event_type: "ride_logged",
        payload: input.metrics ?? input,
      });
      setRiderLocation(ride.rider_id, ride.destination_lat, ride.destination_lng);
      return ride;
    },
  });

  load.next(compute);
  compute.next(persist);

  return new DurableFlowAny(load, {
    checkpointer,
    name: "log-trip",
    version: "1.0.0",
  });
}

export async function startTripFlow(input: TripInput) {
  return buildTripFlow().runDurable({
    runId: `ride:${input.rideId}`,
    shared: { rideId: input.rideId, tripInput: input },
  });
}

class LoadPayoutRideNode extends AsyncNodeAny {
  async prepAsync(shared: Record<string, any>) {
    return shared.rideId as string;
  }

  async execAsync(rideId: string) {
    const ride = getRide(rideId);
    if (!ride) throw new Error(`Ride '${rideId}' not found`);
    const rider = getRider(ride.rider_id);
    if (!rider) throw new Error(`Rider for ride '${rideId}' not found`);
    return { ride, rider };
  }

  async postAsync(
    shared: Record<string, any>,
    _rideId: string,
    result: { ride: Ride; rider: Rider },
  ) {
    shared.ride = result.ride;
    shared.rider = result.rider;
    shared.payout = {
      rideId: result.ride.id,
      amount: result.ride.estimated_fare,
      runId: `payout:${result.ride.id}`,
      operationId: `payout:${result.ride.id}`,
      requestedBy: shared.requestedBy ?? result.rider.name,
    };
    return "default";
  }
}

class StampPayoutApprovalNode extends AsyncNodeAny {
  async execAsync(_prep: unknown, shared: Record<string, any>) {
    return { ...shared.payout, authorizedBy: shared.approval?.by ?? "manager" };
  }

  async postAsync(shared: Record<string, any>, _prep: unknown, payout: unknown) {
    shared.payout = payout;
    return "default";
  }
}

class FinalizePayoutNode extends AsyncNodeAny {
  async execAsync(_prep: unknown, shared: Record<string, any>) {
    setRidePayoutStatus(shared.rideId, "authorized");
    insertRideEvent({
      ride_id: shared.rideId,
      event_type: "payout_authorized",
      payload: { amount: shared.payout.amount, by: shared.approval?.by ?? "manager" },
    });
    return { status: "authorized" };
  }

  async postAsync(shared: Record<string, any>, _prep: unknown, result: unknown) {
    shared.payoutResult = result;
    return "default";
  }
}

class RejectPayoutNode extends AsyncNodeAny {
  async execAsync(_prep: unknown, shared: Record<string, any>) {
    setRidePayoutStatus(shared.rideId, "rejected");
    return { status: "rejected" };
  }

  async postAsync(shared: Record<string, any>, _prep: unknown, result: unknown) {
    shared.payoutResult = result;
    return "default";
  }
}

export function buildPayoutFlow() {
  const load = new LoadPayoutRideNode();
  const gate = new WaitForApprovalNodeAny({
    approvalId: "{{rideId}}",
    promptKey: "approvalPrompt",
    resultKey: "approval",
  });
  const stampApproval = new StampPayoutApprovalNode();
  const authorize = new ReplaySafeNodeAny({
    kind: "payout",
    operationId: "{{rideId}}",
    inputKey: "payout",
    resultKey: "payment",
    execute: ({ input }: { input: any }) =>
      insertPayment({
        ride_id: input.rideId,
        amount: input.amount,
        run_id: input.runId,
        operation_id: input.operationId,
        authorized_by: input.authorizedBy,
      }),
  });
  const finalize = new FinalizePayoutNode();
  const reject = new RejectPayoutNode();

  load.next(gate);
  gate.next(stampApproval, "approve");
  gate.next(reject, "reject");
  stampApproval.next(authorize);
  authorize.next(finalize);

  return new DurableFlowAny(load, {
    checkpointer,
    name: "payout-authorization",
    version: "1.1.0",
    onVersionMismatch: "migrate",
    migrate: ({ shared }: any) => shared,
  });
}

export async function startPayout(rideId: string, requestedBy = "rider") {
  const existing = getPayment(rideId);
  if (existing) return { alreadyAuthorized: true, payment: existing };
  const ride = getRide(rideId);
  if (!ride) throw new Error(`Ride '${rideId}' not found`);
  if (ride.payout_status === "authorized") throw new Error("This trip has already been paid");

  setRidePayoutStatus(rideId, "pending");
  try {
    return await buildPayoutFlow().runDurable({
      runId: `payout:${rideId}`,
      shared: {
        rideId,
        requestedBy,
        approvalPrompt: `${requestedBy} requested KES ${ride.estimated_fare} for trip ${rideId}. Approve payout?`,
      },
    });
  } catch (error) {
    if (!getPayment(rideId)) setRidePayoutStatus(rideId, ride.payout_status);
    throw error;
  }
}

export function listPendingApprovals() {
  const result: Array<{
    runId: string;
    flowName: string;
    approvalId: string;
    prompt: string | null;
    metadata: unknown;
    createdAt: string | null;
  }> = [];

  for (const runId of checkpointer.listRuns()) {
    const run = checkpointer.loadRun(runId);
    for (const approval of cp.listApprovals(runId, { status: "pending" })) {
      result.push({
        runId,
        flowName: run?.flowName ?? "unknown",
        approvalId: approval.approvalId,
        prompt: approval.prompt,
        metadata: approval.metadata,
        createdAt: approval.createdAt,
      });
    }
  }
  return result;
}

export async function decideApproval({
  runId,
  approvalId,
  approved,
  by = "manager",
}: {
  runId: string;
  approvalId: string;
  approved: boolean;
  by?: string;
}) {
  const decision = { by, approved, decidedAt: new Date().toISOString() };
  if (approved) cp.approve(runId, decision, approvalId);
  else cp.reject(runId, decision, approvalId);

  const kind = runId.split(":")[0];
  if (kind === "kyc") return buildOnboardingFlow().runDurable({ runId, resume: true });
  if (kind === "payout") return buildPayoutFlow().runDurable({ runId, resume: true });
  throw new Error(`Unknown run kind '${kind}'`);
}

export function getRunTrace(runId: string) {
  return checkpointer.exportRunTrace(runId, { includeState: true });
}

export function listRecentRuns() {
  return checkpointer.listRuns().slice(-50).reverse().map((runId) => {
    const run = checkpointer.loadRun(runId);
    return {
      runId,
      flowName: run?.flowName,
      status: run?.status,
      step: run?.step,
      updatedAt: run?.updatedAt,
    };
  });
}

export function recentPayouts() {
  return listRides().filter((ride) => ride.payout_status !== "unpaid").slice(0, 50);
}
