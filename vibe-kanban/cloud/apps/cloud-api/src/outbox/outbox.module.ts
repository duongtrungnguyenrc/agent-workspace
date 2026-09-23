import { Global, Module } from '@nestjs/common';
import { OutboxRepository } from './repositories/outbox.repository';

/**
 * Global because the outbox is the one seam between "something happened" and "somebody was told".
 *
 * Services write to it without knowing a socket exists; the realtime dispatcher reads from it without knowing
 * which service wrote the row. Neither module depends on the other, which is what keeps the dependency graph
 * acyclic even though the data flows both ways.
 */
@Global()
@Module({
  providers: [OutboxRepository],
  exports: [OutboxRepository],
})
export class OutboxModule {}
