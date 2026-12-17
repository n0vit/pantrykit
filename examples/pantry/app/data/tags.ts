import { Api } from '../../../../src/api/index.ts';
import type { DishId } from '../../shared/contract.ts';

/** Everything that shows this dish. Also the lane its writes share. */
export const Dish = Api.tag<DishId>('Dish');
/** Everything whose content depends on which dishes there are. */
export const DishList = Api.tag('DishList');
