/**
 * Feature switches. Turning one off only hides it in the app; the data and the
 * server endpoints stay, so it can be switched back on later.
 */
export const FEATURES = {
  /**
   * Stock distributions: issuing pieces to a shopkeeper / line member (Issue Stock,
   * Stock Outward) and tracking how many they sold, returned and still hold.
   */
  stockDistribution: false,
} as const;
