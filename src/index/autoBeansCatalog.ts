import autoBeansData from './data/autoBeans.json';

export type BeanOrigin = 'user' | 'auto';
export type BeanFilterMode = 'all' | 'user' | 'auto';

export interface AutoCreatedBeanDef {
  beanName: string;
  typeName: string;
  fqn: string;
  origin: 'auto';
  source: 'actuator-live' | 'inferred';
  autoConfigClass: string;
  starterHint: string;
  scope: string;
  description: string;
  category:
    | 'core'
    | 'web'
    | 'data'
    | 'security'
    | 'observability'
    | 'messaging'
    | 'resilience'
    | 'ai'
    | 'other';
  /** Simple type names / interfaces that workspace code may inject to receive this bean */
  matchTypes: string[];
  configUri?: string;
  configLine?: number;
}

interface BuiltinAutoBeanTemplate {
  beanName: string;
  typeName: string;
  fqn: string;
  autoConfigClass: string;
  starterHint: string;
  description: string;
  category: AutoCreatedBeanDef['category'];
  matchTypes: string[];
  /** Empty means always present in any Spring Boot app; otherwise matches dependency artifactId/groupId substrings */
  depTriggers: string[];
}

const BUILTIN_AUTO_BEANS = autoBeansData as BuiltinAutoBeanTemplate[];

export function inferAutoCreatedBeans(
  depCoords: Array<{ coord: string; uri?: string; line?: number }>,
  userBeanTypeNames: Set<string>
): AutoCreatedBeanDef[] {
  const lowered = depCoords.map((d) => ({ ...d, lower: d.coord.toLowerCase() }));
  const out: AutoCreatedBeanDef[] = [];

  for (const tpl of BUILTIN_AUTO_BEANS) {
    let matchedDep: { coord: string; uri?: string; line?: number } | undefined;
    if (tpl.depTriggers.length > 0) {
      matchedDep = lowered.find((d) => tpl.depTriggers.some((t) => d.lower.includes(t)));
      if (!matchedDep) continue;
    }
    // Skip if user explicitly declared a custom @Bean of the exact same type & name
    if (userBeanTypeNames.has(tpl.typeName) && tpl.category !== 'core') {
      continue;
    }
    out.push({
      beanName: tpl.beanName,
      typeName: tpl.typeName,
      fqn: tpl.fqn,
      origin: 'auto',
      source: 'inferred',
      autoConfigClass: tpl.autoConfigClass,
      starterHint: matchedDep ? matchedDep.coord : tpl.starterHint,
      scope: 'singleton',
      description: tpl.description,
      category: tpl.category,
      matchTypes: tpl.matchTypes,
      configUri: matchedDep?.uri,
      configLine: matchedDep?.line,
    });
  }
  return out;
}

export function classifyLiveBeanCategory(fqn: string): AutoCreatedBeanDef['category'] {
  const lower = fqn.toLowerCase();
  if (/web|servlet|mvc|tomcat|netty|jackson|http|cors|filter/.test(lower)) return 'web';
  if (/data|jpa|jdbc|hibernate|hikari|sql|redis|mongo|cache|transaction/.test(lower)) return 'data';
  if (/security|oauth|jwt|auth/.test(lower)) return 'security';
  if (/actuate|micrometer|metrics|health|observation|trace|prometheus/.test(lower)) return 'observability';
  if (/kafka|rabbit|amqp|jms|sqs|stream|messaging/.test(lower)) return 'messaging';
  if (/resilience4j/.test(lower)) return 'resilience';
  if (/springframework\.ai/.test(lower)) return 'ai';
  return 'core';
}
