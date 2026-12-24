import { Module } from '@nestjs/common';
import { BudgetController } from './budget.controller.js';
import { BudgetService } from './budget.service.js';
import { ContractsService } from './contracts.service.js';

@Module({
  controllers: [BudgetController],
  providers: [BudgetService, ContractsService],
})
export class BudgetModule {}
