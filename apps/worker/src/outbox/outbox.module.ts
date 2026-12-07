import { Module } from '@nestjs/common';
import { BatchExpander } from '../batch/batch-expander.js';
import { OutboxDispatcher } from './outbox-dispatcher.js';

@Module({ providers: [OutboxDispatcher, BatchExpander] })
export class OutboxModule {}
