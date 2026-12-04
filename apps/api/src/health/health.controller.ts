import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

@ApiTags('Health')
@Controller()
export class HealthController {
  @ApiOperation({ summary: '상태 확인' })
  @Get('health')
  health() {
    return { status: 'ok' };
  }
}
