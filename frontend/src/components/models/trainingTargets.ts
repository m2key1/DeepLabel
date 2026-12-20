import type { TrainingTargets } from '../../api'

/** Whether someone may train at all: the local GPU and the cluster are granted per person. */
export const mayTrain = (targets: TrainingTargets) => targets.local || targets.slurm

export const NO_HARDWARE = 'Training is granted per person - ask an admin for the local GPU, the cluster, or both.'
