// Destination-only ablation for comparison with the path-conditioned forecast.
import { appFeatures, rankDestinations } from '../demo/forecast/application.mjs';
import { mapStream } from '../demo/forecast/stream.mjs';

export function appForecast(train=[]){
  const model=appFeatures(train);
  return {openUser:options=>mapStream(model.openUser(options),rankDestinations)};
}
