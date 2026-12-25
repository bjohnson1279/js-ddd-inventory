import awsLambdaFastify from "@fastify/aws-lambda";
import { initApp } from "./index";

type LambdaProxy = (event: any, context: any) => Promise<any>;

let cachedProxy: LambdaProxy | null = null;
let readyPromise: Promise<LambdaProxy> | null = null;

async function getProxy(): Promise<LambdaProxy> {
  if (cachedProxy) {
    return cachedProxy;
  }
  if (!readyPromise) {
    readyPromise = (async () => {
      process.env.SERVERLESS = "true";
      process.env.DISABLE_WORKERS = "true";
      process.env.DISABLE_WEBSOCKETS = "true";
      process.env.SKIP_STARTUP_MIGRATIONS = "true";
      const app = await initApp();
      if (!app) {
        throw new Error("Fastify app failed to initialize");
      }
      const proxy = awsLambdaFastify(app) as unknown as LambdaProxy;
      await app.ready();
      cachedProxy = proxy;
      return proxy;
    })();
  }
  return readyPromise;
}

export const handler = async (event: any, context: any) => {
  const proxy = await getProxy();
  return proxy(event, context);
};
