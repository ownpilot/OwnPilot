/**
 * Privacy module types
 * Define PII categories and detection results
 */

/**
 * Categories of personally identifiable information
 */
export type PIICategory =
  | 'email'
  | 'phone'
  | 'ssn' // US Social Security Number
  | 'credit_card'
  | 'ip_address'
  | 'date_of_birth'
  | 'name'
  | 'address'
  | 'passport'
  | 'driver_license'
  | 'bank_account'
  | 'api_key'
  | 'password'
  | 'jwt'
  | 'url'
  | 'custom';

/**
 * Severity levels for PII
 */
export type PIISeverity = 'low' | 'medium' | 'high' | 'critical';

/**
 * A single PII detection
 */
export interface PIIMatch {
  /** Category of PII detected */
  readonly category: PIICategory;
  /** The matched text */
  readonly match: string;
  /** Start index in original text */
  readonly start: number;
  /** End index in original text */
  readonly end: number;
  /** Confidence level (0-1) */
  readonly confidence: number;
  /** Severity level */
  readonly severity: PIISeverity;
  /** Pattern name that matched */
  readonly pattern: string;
}

/**
 * Result of PII detection
 */
export interface DetectionResult {
  /** Original text analyzed */
  readonly text: string;
  /** All PII matches found */
  readonly matches: readonly PIIMatch[];
  /** Whether any PII was found */
  readonly hasPII: boolean;
  /** Highest severity found */
  readonly maxSeverity: PIISeverity | null;
  /** Categories of PII found */
  readonly categories: readonly PIICategory[];
} // Remove entirely

/**
 * Pattern definition for PII detection
 */
export interface PIIPattern {
  /** Unique pattern name */
  readonly name: string;
  /** Category of PII this detects */
  readonly category: PIICategory;
  /** Regular expression pattern */
  readonly pattern: RegExp;
  /** Base confidence for this pattern */
  readonly confidence: number;
  /** Severity of this PII type */
  readonly severity: PIISeverity;
  /** Optional validator function */
  readonly validate?: (match: string) => boolean;
}

/**
 * Configuration for the detector
 */
export interface DetectorConfig {
  /** Additional custom patterns */
  customPatterns?: PIIPattern[];
  /** Categories to detect (default: all) */
  categories?: PIICategory[];
  /** Minimum confidence threshold (default: 0.5) */
  minConfidence?: number;
  /** Enable built-in patterns (default: true) */
  useBuiltInPatterns?: boolean;
}
