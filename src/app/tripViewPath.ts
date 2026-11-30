export type TripView = 'schedule' | 'lists';

/** URL of a trip's view: `/trips/:id` (timetable) or `/trips/:id/lists` (LIST-4). */
export function tripViewPath(tripId: string, view: TripView): string {
  return view === 'lists' ? `/trips/${tripId}/lists` : `/trips/${tripId}`;
}
