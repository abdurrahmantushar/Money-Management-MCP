import { getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/express";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { requireBearerAuth } from "@modelcontextprotocol/express";
import type { OAuthTokenVerifier } from "@modelcontextprotocol/express";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { OAuthError, OAuthErrorCode } from "@modelcontextprotocol/server";
import "dotenv/config";
const domain = process.env.AUTH0_DOMAIN;
const audience = process.env.AUTH0_AUDIENCE;

if (!domain || !audience) {
  throw new Error("Auth0 environment variables are missing");
}

const issuer = `https://${domain}/`;

const jwks = createRemoteJWKSet(
  new URL(`https://${domain}/.well-known/jwks.json`)
);

const verifier: OAuthTokenVerifier = {
  async verifyAccessToken(token): Promise<AuthInfo> {
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer,
        audience,
      });

      if (typeof payload.sub !== "string" || typeof payload.exp !== "number") {
        throw new Error("Invalid token claims");
      }

      const authInfo: AuthInfo = {
        token,
        clientId:
          typeof payload.azp === "string" ? payload.azp : payload.sub,
        scopes:
          typeof payload.scope === "string"
            ? payload.scope.split(" ").filter(Boolean)
            : [],
        expiresAt: payload.exp,
        resource: new URL(audience),
        extra: {
          userId: payload.sub,
        },
      };

      return authInfo;
    } catch(error) {
      console.error("JWT Verification Error:", error);
      throw new OAuthError(
        OAuthErrorCode.InvalidToken,
        "Invalid access token"
      );
    }
  },
};

const mcpServerUrl = new URL(
  "https://money-management-mcp-production.up.railway.app/mcp"
);

export const requireAuth = requireBearerAuth({
  verifier,
  expectedResource: mcpServerUrl,
  resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpServerUrl),
});
