import { handleApi, type RankingEnv } from '../../server/api';

export const onRequest = (context: { request: Request; env: RankingEnv; waitUntil: (promise: Promise<unknown>) => void }): Promise<Response> => handleApi(context.request, context.env, { waitUntil: promise => context.waitUntil(promise) });
