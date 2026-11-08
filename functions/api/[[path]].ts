import { handleApi, type RankingEnv } from '../../server/api';

export const onRequest = ({ request, env }: { request: Request; env: RankingEnv }): Promise<Response> => handleApi(request, env);
