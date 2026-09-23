import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'auth:public';

/** Opts a route out of the global JWT guard. Every use is a deliberate hole in the fence, so they stay few. */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
