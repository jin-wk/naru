import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import type { NodeRequest } from '@nestjs/platform-node';
import { type AuthUser, ClerkAuthGuard } from './clerk-auth.guard.js';

@Controller('v1')
export class MeController {
  @Get('me')
  @UseGuards(ClerkAuthGuard)
  me(@Req() req: NodeRequest & { auth?: AuthUser }) {
    return req.auth;
  }
}
