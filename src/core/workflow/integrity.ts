import type {
  ExperienceArtifact,
  InteractionContract,
  ReleaseBundle,
  WorkflowPackage
} from "../../shared/contracts.js";
import { sha256 } from "../lib/hash.js";

export function workflowPackageHash(
  workflow: Omit<WorkflowPackage, "packageHash"> | WorkflowPackage
): string {
  const { packageHash: _packageHash, ...payload } = workflow as WorkflowPackage;
  return sha256(payload);
}

export function interactionContractHash(
  interaction: Omit<InteractionContract, "contractHash"> | InteractionContract
): string {
  const { contractHash: _contractHash, ...payload } = interaction as InteractionContract;
  return sha256(payload);
}

export function experienceArtifactHash(
  experience: Omit<ExperienceArtifact, "bundleHash"> | ExperienceArtifact
): string {
  // bundleHash is the self-referential digest field and status is the only
  // mutable lifecycle field. Every executable binding, including the content
  // address and storage reference, remains covered by this hash.
  const { bundleHash: _bundleHash, status: _status, ...payload } = experience as ExperienceArtifact;
  return sha256(payload);
}

export function releaseBundleHash(bundle: Omit<ReleaseBundle, "releaseHash"> | ReleaseBundle): string {
  const { releaseHash: _releaseHash, ...payload } = bundle as ReleaseBundle;
  return sha256(payload);
}
