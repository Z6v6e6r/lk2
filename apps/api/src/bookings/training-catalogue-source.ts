import type {
  VivaExerciseRecommendationSourceAdapter,
  VivaExerciseRecommendation,
} from '@phub/viva-adapter';

export interface TrainingCatalogueActor {
  readonly tenantKey: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly correlationId: string;
}
export interface TrainingCatalogueSource {
  read(
    input: TrainingCatalogueActor & {
      readonly dates: readonly string[];
      readonly directory?: boolean;
    },
  ): Promise<{
    readonly activities: readonly VivaExerciseRecommendation[];
    readonly completedDates: readonly string[];
  }>;
}

/** One bounded complete-day consumer; credentials and private IDs never enter catalogue DTOs. */
export function createTrainingCatalogueSource(options: {
  readonly access: (actor: TrainingCatalogueActor) => Promise<{
    readonly accessToken: string;
    readonly providerTenantKey: string;
  }>;
  readonly adapter: (
    providerTenantKey: string,
  ) => Pick<VivaExerciseRecommendationSourceAdapter, 'readCompleteTrainingDate'>;
  readonly budgetMs?: number;
}): TrainingCatalogueSource {
  return {
    async read(input) {
      const signal = AbortSignal.timeout(options.budgetMs ?? 12_000);
      const abort = new Promise<never>((_, reject) => {
        signal.addEventListener(
          'abort',
          () => reject(new Error('TRAINING_CATALOGUE_UNAVAILABLE')),
          { once: true },
        );
      });
      const work = async () => {
        const access = await options.access(input);
        signal.throwIfAborted();
        const adapter = options.adapter(access.providerTenantKey);
        // Only the PadlHub viewer directory spans both Viva cities. The LEVEL
        // lookup keeps its original date, reader and admission semantics.
        const regional =
          input.directory &&
          input.tenantKey === 'local-padel' &&
          access.providerTenantKey === 'iSkq6G';
        const read = async (date: string, region?: 'default' | 'spb') => ({
          date,
          activities: await adapter.readCompleteTrainingDate({
            date,
            ...(region ? { directoryRegion: region } : {}),
            accessToken: access.accessToken,
            correlationId: input.correlationId,
            signal,
          }),
        });
        // Keep at most seven provider requests in flight per viewer query.
        const pages = await Promise.allSettled(
          input.dates.map((date) => read(date, regional ? 'default' : undefined)),
        );
        signal.throwIfAborted();
        if (regional) {
          pages.push(...(await Promise.allSettled(input.dates.map((date) => read(date, 'spb')))));
          signal.throwIfAborted();
        }
        const complete = pages.flatMap((page) => (page.status === 'fulfilled' ? [page.value] : []));
        if (!complete.length) throw new Error('TRAINING_CATALOGUE_UNAVAILABLE');
        const byId = new Map<string, VivaExerciseRecommendation>();
        for (const { activities } of complete) {
          for (const item of activities) if (!byId.has(item.id)) byId.set(item.id, item);
        }
        return {
          activities: [...byId.values()],
          completedDates: input.dates.filter(
            (date) => complete.filter((page) => page.date === date).length === (regional ? 2 : 1),
          ),
        };
      };
      return await Promise.race([work(), abort]);
    },
  };
}
